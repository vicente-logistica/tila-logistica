# Revisión final de seguridad — pre-fase 5

> **Estado (2026-10-11):** cambios **solo locales** en `feat/empresas-fase1` (sobre `8dd8bbd`). No se ejecutó SQL ni se tocó
> Supabase, Vercel, staging ni producción. Complementa `04-VEHICULOS-SERVIDOR.md` y `05-CIERRE-VEHICULOS-DOCUMENTACION.md`.

## 1. Suplantación mediante `x-user-id`

**Inventario (76 rutas):** 30 con sesión estricta (módulo de empresas, configuración admin, vehículos, documentación, subidas,
evidencias del admin), 35 con identidad por `resolverUsuario`, 11 públicas a propósito (login, logout, altas, webhook de Mercado
Pago con firma, `distancia`, módulo/registro/invitaciones de empresas con token).

**Hallazgo:** 25 rutas leían `req.headers.get("x-user-id")` **crudo**, entre ellas TODAS las de admin (billetera, cargas,
usuarios, reset-password), aceptar/estado/GPS/evidencias/cancelar viajes, cobrar (`billetera/acreditar`), pagar
(`mercadopago/crear-preferencia`), chat y vehículos. Esas rutas **no se habrían cerrado ni con `TILA_AUTH_MODE=strict`**.

**Hecho (local):** las 25 pasan por `resolverUsuario(req)`. En el modo actual (`legacy`) el comportamiento es **idéntico**; con
`dual` se mide quién depende del header y con `strict` solo vale la sesión firmada. Un test impide volver a leer el header crudo y
otro exige que toda ruta tenga identidad salvo la lista de públicas.

**Sigue ABIERTO hasta cambiar el modo en Vercel:** en `legacy`, cualquiera que conozca el id de un usuario (hoy legible con la
clave anon mientras no se aplique C4 de la fase 0) puede actuar como ese chofer, cliente o admin. Es la vulnerabilidad más grave
que queda. Procedimiento: E4 (`TILA_SESSION_SECRET` + `legacy`) → E5 (`dual`, medir `[auth-migracion]`) → E6 (`strict`).

## 2. Cuentas suspendidas con sesiones viejas

Regla central `app/lib/estadoCuenta.ts`, aplicada en cada ruta que opera, con el estado leído **en la base**:

| Tipo | Rutas | Regla |
|---|---|---|
| Nueva | aceptar, cargas disponibles, ponerse en línea (`chofer/estado` con `online: true`), publicar, republicar, cotizar, pagar | Chofer: solo `aprobado`. Cliente: no `suspendido`. Eliminado: no |
| En curso | avanzar/terminar viaje, GPS, evidencias, cancelar (chofer y cliente), cobrar un viaje finalizado, historial del cliente | Solo bloquea cuentas eliminadas (no se abandona una carga en viaje) |

**Cliente suspendido:** ve su historial y cancela sus cargas **solo con sesión firmada de su propia cuenta** (nunca por el
header) y cada acción queda en `auditoria_operaciones` (S5); si la tabla aún no existe, en los logs (`[auditoria]`). No puede
crear operaciones.

**Decidido (2026-10-11):** un chofer **suspendido** termina los viajes ya aceptados (GPS, paradas, evidencias, cobro) pero no
acepta nuevos ni se pone en línea. Para fraude, riesgo grave o disposición legal el admin usa el **bloqueo inmediato**
(`estado_aprobacion = "bloqueado"`, con motivo y auditado): corta también lo que está en curso y el admin **libera** sus viajes
para reasignarlos (`POST /api/admin/cargas/liberar`). Chat: una cuenta suspendida solo escribe sobre viajes en curso (auditado);
bloqueada o eliminada no escribe. No se borra ningún dato. Detalle y plan de despliegue: `07-PLAN-DESPLIEGUE-SEGURIDAD.md`.

## 3. Archivos privados: autorización real

- Lecturas: el chofer solo recibe URLs firmadas de archivos de **su** carpeta; el admin, de la carpeta del chofer consultado y de
  `evidencias/{esa carga}/`. Una fila vieja que apunte al archivo de **otro** no se firma **ni se devuelve cruda** (con el bucket
  todavía público, la cruda abriría el archivo).
- Subidas: el servidor fija la ruta; evidencias solo del chofer asignado y en estado operativo.
- Rutas con sesión **estricta**; la subida de documentos admite además la sesión de alta (30 min).
- Riesgo residual: una URL firmada vale 10 minutos para quien la reciba.

## 4. Evidencias: datos, no solo fotos

`viaje_evidencias` tiene `SELECT` para `public` (nombres, observaciones, coordenadas, eventos) e `INSERT` público (C5B).
El navegador ya no la lee. **S4** (`20261011_cerrar_acceso_anon_viaje_evidencias.sql`) elimina ambas policies y revoca tabla y
secuencia a anon/authenticated. Rollback: solo la lectura exacta (no recrea el alta pública, que es de C5B).
**Orden:** aplicar C5B (fase 0) **antes** que S4 (C5B verifica que exista `viaje_evidencias_select`; si S4 fue antes, C5B
aborta sin tocar nada, y alcanza con S4).

## 5. Compatibilidad de S1–S5 con las operaciones actuales

Verificado en el código: ningún código de servidor usa la clave anon; el navegador no lee `vehiculos`, `documentacion_chofer`
ni `viaje_evidencias`, ni sube a los buckets con la anon; no hay Realtime ni funciones de base sobre esas tablas (Realtime:
`cargas`, `mensajes_viaje`, `paradas_viaje`, `usuarios`); el único trigger (`vehiculos_updated_at`) corre con service_role;
`documentacion-empresas` no se toca. Las escrituras siguen por service_role. **Condición:** el código debe estar desplegado
antes que cualquier migración (las versiones viejas en caché sí leen con la anon).

| Migración | Rollback | Riesgo si se revierte |
|---|---|---|
| S1 vehículos | policy exacta + SELECT a anon | reabre la lectura |
| S2 documentación | ídem | ídem |
| S3 buckets privados | buckets públicos + 6 policies | reabre lectura y escritura de archivos |
| S4 evidencias | solo la lectura exacta | reabre la lectura |
| S5 auditoría | borra la tabla **solo si está vacía** | — |

## 6. Vulnerabilidades que siguen abiertas

1. **`TILA_AUTH_MODE=legacy`** (§1): suplantación de cualquier usuario en 35 rutas. Crítica.
2. **Fase 0 sin aplicar en producción** (C2–C5 en `fix/fase0-contencion`): la anon modifica `usuarios` (incluido `rol`), lee
   columnas sensibles y los ids de admins, crea usuarios, paradas y evidencias.
3. **`paradas_viaje`**: lectura y actualización anónimas (direcciones, contactos de retiro/entrega). *Código y S6 preparados
   (2026-10-11), sin aplicar.*
4. **Rutas públicas sin límite de intentos**: login, altas, `distancia` (costo de la API de mapas), invitaciones.
5. **Chofer pendiente/rechazado**: no inicia sesión, pero en `legacy` podría operar rutas "en curso" con el header (se cierra con
   `strict`).
6. Versiones viejas de la web en caché (Android incluido) hasta recargar.

## 7. Qué falta implementar

1. E4–E6 (configuración de Vercel; el código ya está listo).
2. Aplicar fase 0 y S1–S5 en staging y producción, en orden.
3. ~~Cierre de `paradas_viaje` y del Realtime con anon~~ → preparado (S6, S7, R1; ver `07-PLAN-DESPLIEGUE-SEGURIDAD.md`).
4. Límite de intentos en el Firewall de Vercel para rutas públicas.
5. Panel admin para consultar `auditoria_operaciones` (hoy, por SQL).
6. ~~Decisiones: chofer suspendido con viaje en curso; chat de cuentas suspendidas~~ → decididas e implementadas (§2).

## 8. Verificaciones en staging (no ejecutadas)

**Preparación**
- [ ] `TILA_SESSION_SECRET` (≥ 32) en el proyecto de staging de Vercel; `TILA_AUTH_MODE` sin definir (`legacy`).
- [ ] Deploy de `feat/empresas-fase1` a staging; seed de staging (choferes A/B aprobados, cliente C, admin, chofer suspendido,
      cliente suspendido, empresa con titular).
- [ ] Fase 0 (C2–C5) aplicada en staging y su regresión en verde.

**Web (navegador de escritorio y móvil)**
- [ ] Login de cada rol → cookie `tila_sesion` HttpOnly/Secure/SameSite=Lax.
- [ ] Alta de chofer nueva con todos los documentos y vehículo (sesión de alta).
- [ ] Panel chofer: documentos y vehículo visibles (enlaces firmados abren y vencen a los 10 min); cambiar vehículo activo;
      subir un documento y una foto de vehículo; ponerse en línea.
- [ ] Chofer: ver cargas, aceptar, avanzar estados, GPS, foto de carga y de descarga, finalizar, cobro en billetera.
- [ ] Cliente: cotizar, publicar, pagar (sandbox de Mercado Pago), ver vehículo del chofer, historial, cancelar.
- [ ] Admin: documentos de un chofer (miniaturas), aprobar, evidencias con foto, suspender/reactivar, empresas.
- [ ] Sin cookie (borrarla en DevTools): cada panel muestra "volvé a iniciar sesión" y ninguna lectura privada devuelve datos.
- [ ] Cookie de otra cuenta (iniciar como B con el `usuario` de A en localStorage): aviso de sesión, sin datos de A.
- [ ] Chofer suspendido con sesión abierta: no se pone en línea ni acepta; termina un viaje ya aceptado (si se confirma).
- [ ] Cliente suspendido: no inicia sesión nueva; con sesión firmada abierta ve historial y cancela; no cotiza/publica/paga;
      quedan filas (o líneas `[auditoria]`) de esas acciones.
- [ ] Titular suspendido: su empresa aprobada pasa a suspendida; despachante en solo lectura; reactivar la cuenta no reactiva la
      empresa.
- [ ] `TILA_AUTH_MODE=dual` y luego `strict` en staging: todo lo anterior sigue funcionando; un `curl` con solo `x-user-id`
      recibe 401 en aceptar, estado, billetera, admin y pagos.

**Android (APK instalada apuntando a staging, o `server.url` de staging)**
- [ ] Login, cierre y reapertura de la app: la sesión persiste (cookie del WebView).
- [ ] Alta de chofer con cámara y galería; foto de evidencia con la cámara.
- [ ] Abrir un documento firmado (se abre en el navegador del sistema).
- [ ] Sesión vencida: el aviso lleva a /login sin cerrar la app.
- [ ] GPS en segundo plano durante un viaje; notificaciones de chat.

**Base (después del código, en este orden):** S1 → S2 → S3 → S4 → S5, con su `NOTICE … OK`; tras cada una:
- [ ] con la clave anon: `select` de la tabla cerrada vacío/denegado; URL `…/object/public/documentacion-choferes/…` → 400;
      subida anónima directa → denegada;
- [ ] repetir los flujos web y Android de arriba;
- [ ] ensayo de rollback y nueva aplicación;
- [ ] Logs de Supabase sin errores de service_role ni de Storage `sign`.

## 9. Pruebas locales

`app/lib/revisionFinal.test.mjs` (**11**): sin header crudo en ninguna ruta, inventario de identidad, regla de estado, rutas de
operación, chofer suspendido y "en línea", cliente suspendido (sesión firmada + auditoría), auditoría con y sin tabla, firma solo
de archivos del dueño (chofer, vehículo, evidencias), S4 y S5. Mutaciones **16/16**.
