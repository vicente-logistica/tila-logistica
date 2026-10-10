# Cierre definitivo — vehículos, documentación de choferes y archivos (pre-fase 5)

> **Estado (2026-10-10):** código, migraciones y rollbacks **solo locales** en `feat/empresas-fase1`, sin commit. No se
> ejecutó SQL ni se tocó Supabase, Vercel, staging ni producción. Reemplaza el "paso B" de `04-VEHICULOS-SERVIDOR.md`.

## 1. Qué se cierra

| # | Vulnerabilidad | Cierre en código | Cierre en base |
|---|---|---|---|
| V1 | `vehiculos_select_anon`: la clave pública lee todos los vehículos | Lecturas por API con sesión firmada (ya en `9c43b3b`); **sin alternativa anónima** | S1 |
| V6 | `documentacion_chofer_select_anon`: la clave pública lee la documentación de todos los choferes (incluido el código de antecedentes) | `GET /api/chofer/documentacion` y `GET /api/admin/choferes/[id]/documentacion` | S2 |
| V7 | Buckets `documentacion-choferes` y `vehiculos` **públicos** + policies que dejan a anon **leer, subir y sobrescribir** DNI, licencias, antecedentes, seguros, VTV, fotos de vehículos y de evidencias | Subidas con token firmado emitido por el servidor; lecturas con URLs firmadas de 10 min | S3 |
| V8 | `POST /api/cargas/evidencia` guardaba cualquier `foto_url` | Solo una foto de `evidencias/{esa carga}/` del Storage del proyecto; otra URL se descarta | — |
| V9 | `refDesdeUrl`: `a/../b` se normalizaría a otra ruta | Se rechazan segmentos `.`/`..` (también codificados) antes de interpretar la URL | — |

Sesión ausente, vencida, inválida o de **otra cuenta** → 401/403 sin datos. El navegador muestra `<AvisoSesionVencida />`
("volvé a iniciar sesión") en panel chofer, panel cliente, admin y viaje activo. No existe ninguna lectura anónima de
`vehiculos`, `documentacion_chofer` ni `viaje_evidencias`, ni subidas directas a esos buckets (lo verifica un test que
recorre todo `app/`).

## 2. Diseño de archivos privados (`app/lib/archivosPrivados.ts`)

- **Referencia:** lo guardado en la base sigue siendo la URL con formato público (`…/object/public/{bucket}/{ruta}`). Con el
  bucket privado no abre nada; el servidor la convierte en URL firmada. **No hay que migrar datos.**
- **Subida de documentos:** `POST /api/chofer/archivos/subida` `{tipo, bucket, ext}` → el servidor fija la ruta
  `{chofer de la sesión}/{tipo}.{ext}` (la misma de siempre), firma con reemplazo y devuelve `{ruta, token, referencia}`. Acepta
  la sesión de alcance "registro" (alta de chofer). Luego el navegador confirma con los endpoints de siempre.
- **Subida de evidencias:** `POST /api/cargas/evidencia/subida` `{carga_id, prefijo, ext}` → solo el chofer asignado, con la
  carga en estado operativo; ruta `evidencias/{carga}/{prefijo}_{ms}.{ext}`, sin reemplazo.
- **Lecturas:** documentación propia, vehículos propios (campos `*_url`) y, para admin, documentación de un chofer y evidencias
  de un viaje; todas con URLs firmadas. Si la firma falla se devuelve la referencia (no abre, pero conserva "hay documento").
- **Funciona con los buckets públicos y privados**: por eso el código va primero y S3 después, y el rollback de S3 no exige
  volver atrás el código.

## 3. Compatibilidad

| Flujo | Cómo sigue funcionando |
|---|---|
| Alta de chofer (web y Android) | Sube con la sesión de alcance "registro" que ya emite el alta |
| Panel chofer: documentos, vehículos, ponerse en línea | Lecturas por API. Si una lectura **falla**, el chofer **no** es sacado de línea (solo se avisa "volvé a ingresar") |
| Viaje activo: fotos de carga/descarga | Subida firmada; si falla, la evidencia se registra sin foto (como antes ante un error) |
| Panel cliente | Vehículos por API (sin cambios respecto de `9c43b3b`) |
| Admin: documentación de choferes, aprobación, evidencias | Por API con sesión firmada de admin |
| Android / iOS | La app carga `https://tila-logistica.vercel.app` (Capacitor `server.url`): la cookie de sesión es de primera parte. Los enlaces firmados abren igual que los públicos |
| Quien no tenga cookie de sesión | Debe iniciar sesión **una vez** (el aviso lo lleva al login sin cerrar la app) |

## 4. Decisiones de negocio implementadas

- **Cliente suspendido:** no inicia sesión (login 403) ni cotiza, paga, publica o republica (ya bloqueados). **Sí** puede ver su
  historial y cancelar/ocultar sus cargas (no crea operaciones nuevas). *Confirmar si cancelar también debe bloquearse.*
  Cliente pendiente o rechazado: sin cambios.
- **Titular suspendido** (suspender, rechazar o eliminar su cuenta desde "Usuarios"):
  - sus empresas **aprobadas** pasan a `suspendida` con motivo y autor; el admin ve un aviso con la cantidad;
  - además, mientras la cuenta del titular esté bloqueada, cualquier empresa suya queda **en solo lectura** para todos sus
    miembros (aunque el marcado falle o la empresa esté pendiente);
  - reactivar la cuenta **no** reactiva la empresa: lo decide un admin en "Empresas";
  - **no se borra nada**: ni empresas, ni miembros, documentos, viajes o historial.

## 5. Migraciones (no ejecutadas)

| Id | Archivo | Rollback |
|---|---|---|
| S1 | `supabase/migrations/20261010_cerrar_lectura_anon_vehiculos.sql` — DROP de la policy + `REVOKE ALL` a anon/authenticated | Recrea la policy exacta + `GRANT SELECT` a anon (no amplía) |
| S2 | `supabase/migrations/20261010_cerrar_lectura_anon_documentacion_chofer.sql` — ídem para `documentacion_chofer` | Ídem |
| S3 | `supabase/migrations/20261010_buckets_privados_choferes_vehiculos.sql` — `public = false` + DROP de las 6 policies | Buckets públicos + 6 policies con su texto exacto |

Todas: transacción, guarda que **aborta sin tocar nada** si encuentra una definición distinta de la de producción,
idempotentes y con verificación final. S3 no borra archivos ni toca `documentacion-empresas`.

## 6. Procedimiento de implementación segura

**Prerrequisitos:** `TILA_SESSION_SECRET` (≥ 32 caracteres) en Vercel para staging y producción; `TILA_AUTH_MODE` sin cambios.

| Paso | Dónde | Acción | Verificación | Reversión |
|---|---|---|---|---|
| 1 | Staging | Deploy del código | Login (cookie `tila_sesion`); alta de chofer completa con documentos; panel chofer en línea; subir documento y doc. de vehículo; viaje con foto de carga y descarga; admin ve docs y fotos; cliente ve vehículo del chofer; Android (instalada) igual; sin cookie → aviso y login | Redeploy anterior |
| 2 | Staging | S1 y S2 | `NOTICE S1 OK` / `S2 OK`; con la clave anon, `select` de `vehiculos` y `documentacion_chofer` → vacío/denegado; repetir pruebas del paso 1 | Rollbacks S1/S2 |
| 3 | Staging | S3 | `NOTICE S3 OK`; una URL `…/object/public/documentacion-choferes/…` → 400/404; subida anónima directa → denegada; **subidas firmadas funcionan** (alta, documentos, vehículo, evidencias); docs y fotos visibles en admin y paneles | Rollback S3 (el código no cambia) |
| 4 | Producción | Deploy del código, horario de poco tráfico | Lo mismo que el paso 1 con una cuenta de prueba; logs de Vercel: 401 de las rutas nuevas (usuarios sin cookie) y 5xx | Redeploy anterior |
| 5 | Producción | Esperar 24–48 h | 401 en descenso, sin 5xx; soporte sin reclamos de documentos | — |
| 6 | Producción | S1 + S2 | Igual que el paso 2 | Rollbacks S1/S2 |
| 7 | Producción | S3 | Igual que el paso 3 | Rollback S3 |
| 8 | — | Recién ahora | Puede empezar la fase 5 (vehículos de empresa) | — |

Supabase Logs a vigilar tras 6 y 7: `permission denied` / `row-level security` de anon (deberían aparecer solo por clientes
viejos o abuso) y errores de Storage `403` en `object/sign` o `upload/sign` (no deberían aparecer).

## 7. Riesgos que permanecen

1. **Reingreso:** usuarios sin cookie deberán iniciar sesión una vez; con versiones viejas en caché, el aviso no aparece hasta
   recargar.
2. **Supabase a confirmar en staging:** que `uploadToSignedUrl` funcione con el bucket privado sin policies (debería: el token
   lo firma service_role) y que el SQL Editor pueda modificar `storage.buckets`/`storage.objects` (si no, panel de Storage).
3. **`viaje_evidencias` sigue legible con la anon** (nombres de receptores, coordenadas, referencias de fotos —estas ya no abren
   tras S3). Siguiente cierre recomendado, igual que `paradas_viaje`.
4. **Rutas de chofer y admin con `x-user-id`** (aceptar viajes, estado, billetera, etc.): un chofer o cliente suspendido con una
   sesión local vieja todavía puede usar las rutas que no validan su estado. Se resuelve con `TILA_AUTH_MODE=strict` (E4–E6).
5. Los archivos ya subidos siguen en las mismas rutas; quien los haya descargado antes del cierre conserva la copia.
6. URLs firmadas: válidas 10 minutos para quien las reciba (p. ej. si se reenvía el enlace).

## 8. Pruebas

- `app/lib/cierreArchivos.test.mjs` (**14**): referencias (host, bucket, `..`), firma, subidas (ruta fijada por el servidor,
  roles, chofer asignado, estados, sin reemplazo de evidencias), validación de `foto_url`, lecturas propias y de admin, rutas
  con sesión estricta, subidas del navegador, cliente suspendido, titular suspendido (marcado y solo lectura), S1–S3 y rollbacks.
- `app/lib/seguridadVehiculos.test.mjs` (14, actualizado): ninguna lectura anon ni subida directa en todo `app/`, aviso de
  sesión en los cuatro paneles, lectura fallida no saca de línea, login de cliente suspendido.
- `npm test` **470/470**; suite de staging 496 / 0 / 51 omitidos (igual que antes); `tsc` sin errores; lint sin problemas
  nuevos (admin y SubirDocumentacion bajan errores); **mutaciones 26/26**.
