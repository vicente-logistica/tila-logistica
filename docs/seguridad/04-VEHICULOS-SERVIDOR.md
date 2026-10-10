# Seguridad pre-fase 5 — Lectura anónima de vehículos y cuentas `empresa` en el panel admin

> **Actualización:** el cierre definitivo (sin lectura de transición, migraciones S1–S3, buckets privados) está en
> `05-CIERRE-VEHICULOS-DOCUMENTACION.md`, que reemplaza el paso B de este documento.
>
> **Estado (2026-10-10):** diseño y cambios **solo locales** en `feat/empresas-fase1`. No se ejecutó SQL ni migraciones, no se
> tocaron políticas RLS ni Supabase, staging, producción o Vercel. La policy `vehiculos_select_anon` **sigue abierta**: este
> trabajo prepara su cierre (paso B), que requiere autorización.

## 1. Vulnerabilidades encontradas

| # | Hallazgo | Gravedad | Estado |
|---|---|---|---|
| V1 | `vehiculos_select_anon` (`USING (true)`, rol `anon`) + `GRANT ALL` a `anon`: con la clave pública cualquiera lee **todos** los vehículos (patentes, dueños, URLs de cédula verde, seguro y VTV). Con la migración de la fase 1 también leería `empresa_id` y `disponibilidad` de la flota de cada empresa | **Crítica (BLOQUEANTE de la fase 5)** | Lecturas del navegador migradas al servidor (paso A, local). Cierre de la policy pendiente (paso B) |
| V2 | Una cuenta **suspendida o rechazada** por TILA seguía gestionando empresas: `usuarioDeSesion` solo miraba `eliminado`, y la cookie de sesión dura 90 días | Alta (módulo apagado en producción) | Corregido |
| V3 | El login dejaba entrar a una cuenta `empresa` suspendida (solo valida el estado de los choferes) | Alta (módulo apagado) | Corregido (solo cuentas `empresa`; cliente y chofer sin cambios) |
| V4 | El panel admin no permitía suspender ni filtrar cuentas `empresa`: aparecían en "Todos los roles" pero solo con "Eliminar" | Media | Corregido |
| V5 | `PATCH /api/admin/usuarios/[id]/estado` leía el header `x-user-id` crudo, ignorando `TILA_AUTH_MODE` (a diferencia de `GET /api/admin/usuarios`) | Alta (preexistente) | Alineado con `resolverUsuario`: idéntico en `legacy`, solo sesión firmada en `strict`. Las otras rutas admin siguen con el header crudo (ver §6) |

## 2. Inventario de lecturas de `vehiculos`

| Id | Origen | Qué lee | Antes | Ahora |
|---|---|---|---|---|
| R14 | `app/components/GestionVehiculosChofer.tsx` | vehículos del chofer (`*`) | anon | `GET /api/chofer/vehiculos` |
| R15 | `app/panel-chofer/page.tsx` | vehículo activo (`*`) por id | anon | `GET /api/chofer/vehiculos` (se elige el activo entre **sus** vehículos) |
| R16 | `app/panel-cliente/page.tsx` | 6 columnas del vehículo activo de los choferes de sus viajes | anon, cada 5 s | `GET /api/cargas/vehiculos-cliente`, solo cuando cambia el conjunto de vehículos |
| — | `app/api/chofer/vehiculos/**`, `vueltaACasaServidor.ts`, `empresas/contextoChofer.ts` | — | service_role (servidor) | sin cambios |

No hay suscripciones Realtime a `vehiculos` ni otros `select` embebidos. El panel admin no lee `vehiculos`.

## 3. Diseño (paso A, implementado localmente)

**Servidor — `app/lib/vehiculosServidor.ts`** (independiente del módulo de empresas):
- `procesarMisVehiculos`: cuenta `chofer`, no eliminada; solo `chofer_id = sesión` (filtro en la consulta y de nuevo en memoria).
- `procesarVehiculosDeMisViajes`: cuenta `cliente`; toma sus cargas **visibles** (`oculto_cliente` ≠ true) con chofer, el
  `vehiculo_activo_id` de esos choferes y devuelve el vehículo **solo si pertenece a ese chofer** (un puntero inconsistente no
  sirve para leer un vehículo ajeno). 6 columnas, sin URLs de documentos.
- Columnas **explícitas**: las anteriores a la fase 1 (lo mismo que devolvía `select("*")` hasta hoy). `empresa_id` y
  `disponibilidad` nunca salen. Los vehículos de empresa (`chofer_id` NULL) no entran por ninguna de las dos rutas.
- Las respuestas llevan `usuario_id` (el de la sesión).

**Rutas** — `GET /api/chofer/vehiculos` (nuevo GET junto al POST existente) y `GET /api/cargas/vehiculos-cliente`: sesión
**estricta** (`requerirSesion`: cookie firmada o Bearer; `x-user-id` se ignora; sin `TILA_SESSION_SECRET` → 401).

**Navegador — `app/lib/vehiculosCliente.ts`**: único lugar que lee vehículos.
- Pide a la ruta; si responde 200 con el `usuario_id` de la cuenta del panel, usa esos datos.
- **Transición:** si la ruta responde 401/403 (usuario sin cookie de sesión, p. ej. sesiones previas al secreto) o la cookie es
  de **otra** cuenta, hace la lectura anon de siempre (`lecturaAnonTransicion*`). Con la policy abierta, el comportamiento es
  idéntico al actual: ningún panel se rompe aunque el secreto no esté configurado. Ante errores 5xx **no** cae a la anon.
- Tests estáticos garantizan que la anon no lee `vehiculos` en ningún otro archivo del navegador.

**Compatibilidad**: chofer independiente (alta y activación de vehículos, documentación, panel, GPS, viajes) y panel cliente
sin cambios de comportamiento. panel-cliente hace **menos** pedidos que antes (caché por conjunto de vehículos).

## 4. Cuentas `empresa` en el panel admin (implementado localmente)

- Lista: `GET /api/admin/usuarios` ya devolvía todos los roles; se suma el filtro **"Empresas (cuentas)"** y un distintivo.
- Acciones: **Suspender cuenta de empresa / Reactivar**, por la misma acción de estado de siempre (`estado_aprobacion`).
  Restablecer contraseña y eliminar/restaurar ya funcionaban.
- Efecto de suspender (o rechazar): el **login** responde 403; y aunque la persona tenga una cookie vigente, **todas** las rutas
  del módulo de empresas responden 403 (`usuarioDeSesion` → `ESTADOS_CUENTA_BLOQUEADOS`). `/empresa` y `/mi-empresa` muestran
  "Tu cuenta está suspendida"; las tarjetas de los paneles no muestran nada. Lo mismo vale para un chofer-titular suspendido
  (ya no podía iniciar sesión; ahora tampoco gestiona con una cookie previa).
- `pendiente` **no** bloquea: es el valor por defecto de clientes y cuentas `empresa`.
- Clientes: **sin cambios** (un cliente suspendido sigue pudiendo iniciar sesión como hasta hoy; ver §6).

## 5. Plan de despliegue

**Paso A — código (sin cambios de base).** Requiere autorización de push/deploy.
1. Confirmar `TILA_SESSION_SECRET` en Vercel (sin él, todo usa la lectura de transición: igual que hoy, sin beneficio).
2. Deploy a staging → regresión `flujos.mjs` + verificación manual de los tres paneles (chofer con y sin cookie, cliente con
   viajes de varios choferes, Android).
3. Producción. Medir en los logs de Vercel las respuestas 401 de las dos rutas GET (usuarios todavía sin cookie).

**Paso B — cierre (migración, requiere autorización explícita).** Cuando los 401 sean residuales (o se acepte pedir un nuevo
inicio de sesión una vez), en un **mismo** cambio:
1. borrar las funciones `lecturaAnonTransicion*` (un 401 pasa a mostrar "volvé a iniciar sesión") y actualizar el test estático;
2. migración propuesta (no creada todavía como archivo para que no pueda aplicarse por error):
   ```sql
   BEGIN;
   DROP POLICY IF EXISTS vehiculos_select_anon ON public.vehiculos;
   REVOKE ALL ON TABLE public.vehiculos FROM anon, authenticated;  -- hoy tienen GRANT ALL; RLS ya negaba escrituras
   COMMIT;
   ```
   Rollback: recrear la policy con su texto exacto (`FOR SELECT TO anon USING (true)`) y `GRANT SELECT` a `anon` (no `ALL`).
3. staging: `regresion-anon.mjs` con R14–R16 esperando **cerrado** + flujos; luego producción.

**Paso C.** Recién con el paso B aplicado en producción puede existir el primer vehículo de empresa (fase 5).

## 6. Pendientes antes de la fase 5

1. **Paso A desplegado y paso B aplicado** (arriba). Sin el paso B la fase 5 no puede cargar vehículos de empresa.
2. **URLs de documentos de vehículos**: `cedula_verde_url`, `seguro_url`, `vtv_rto_url` apuntan a Storage; si el bucket sigue
   público (hallazgo de la auditoría del 18/09), cerrar la policy no protege esos archivos. Los documentos de flota de empresa
   deben ir a un bucket privado con URLs firmadas, como `documentacion_empresa`.
3. **`documentacion_chofer_select_anon`** (R10–R13): mismo patrón que V1 para documentos personales de choferes. Recomendado
   migrarlo igual antes de abrir el módulo.
4. **Rutas admin con `x-user-id` crudo** (billetera, cargas, usuarios/[id], reset-password — esta última bloqueada por la regla C1
   del Firewall): pasarlas a `resolverUsuario` o a sesión estricta como parte de E4–E6.
5. **Decisiones de negocio**: (a) ¿un cliente suspendido debe dejar de iniciar sesión? (hoy entra); (b) al suspender o eliminar la
   cuenta del **titular**, la empresa queda sin titular activo: hoy el admin puede suspender la empresa desde "Empresas";
   definir si debe hacerse automáticamente o pedir confirmación.
6. En la fase 5, la vista del cliente debe mostrar el vehículo **del viaje** (`viaje_asignaciones`), no el vehículo activo del
   chofer, y la ruta de flota debe usar los permisos de empresa (`ver_flota`).

## 7. Pruebas

- `app/lib/seguridadVehiculos.test.mjs` (**14**): solo vehículos propios; columnas explícitas sin `empresa_id`/`disponibilidad`;
  roles, eliminados y errores; cliente: solo choferes de sus viajes visibles, control de dueño, aislamiento entre clientes y
  vehículos de empresa; rutas con sesión estricta; única lectura anon en la transición; caché del panel cliente; cuentas
  suspendidas/rechazadas sin acceso a empresas; login; panel admin; estado `cuenta_suspendida` en el navegador.
- Ajustes sin debilitar: `empresas.test.mjs` (la lista de integraciones con sesión estricta suma las dos rutas de vehículos) y
  `fase4Transportista.test.mjs` (el login API solo puede mencionar `empresa` dentro del bloqueo de suspensión).
- **Mutaciones 18/18 detectadas** (filtro por chofer, rol, columnas, viajes ocultos, dueño del vehículo, viajes de otro cliente,
  ambas rutas con header, transición ante 5xx, cookie de otra cuenta, lectura anon fuera de la transición, caché, suspendido,
  rechazado, login, botón admin, ruta de estado con header, estado del hook).
