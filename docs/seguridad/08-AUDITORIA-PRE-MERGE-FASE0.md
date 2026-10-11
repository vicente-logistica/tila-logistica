# Auditoría previa al merge de fase 0 — incidencias, bloqueo, Realtime y compatibilidad

> **Estado (2026-10-11):** cambios **solo locales** en `feat/empresas-fase1` sobre `557b36e`, sin commit. No se hizo el
> merge de `fix/fase0-contencion`, no se ejecutó SQL y no se tocó Supabase, Vercel, staging ni producción.
> Complementa `07-PLAN-DESPLIEGUE-SEGURIDAD.md` (plan y orden de implementación).

## 1. Liberación de viajes: incidencia y reasignación supervisada

**Problema:** `POST /api/admin/cargas/liberar` devolvía a "pendiente" (disponible para cualquier chofer) un viaje con la
carga ya retirada si el admin confirmaba (`forzar`). Otro chofer habría ido al origen y la mercadería no estaba ahí.

**Diseño (implementado, sin migraciones):**

| Situación | Resultado | Quién conserva el viaje |
|---|---|---|
| Antes del retiro ("Chofer asignado", "En camino") | vuelve a `pendiente` sin chofer (la mercadería sigue en el origen) | nadie: lo toma otro chofer |
| Con la carga retirada ("Carga retirada", "En ruta", "Descarga completada") | pasa a **`Incidencia`**; ya no existe `forzar` | el chofer que tiene la mercadería (custodia) |
| `Incidencia` → reasignación supervisada | `POST /api/admin/cargas/incidencia/reasignar { carga_id, chofer_id, motivo }`: chofer **aprobado** (no suspendido, bloqueado, pendiente ni eliminado), distinto del anterior; sigue en **"Carga retirada"** | el chofer nuevo |

- **Trazabilidad:** auditoría `abrir_incidencia` (chofer, estado previo, pago, motivo) y `reasignar_incidencia` (chofer anterior y
  nuevo, cómo se coordinó el transbordo, horarios de aceptación e inicio anteriores). Las evidencias del primer chofer quedan
  con su `chofer_id`.
- **GPS:** la incidencia no toca `lat`/`lng`/`ultima_senal_at` (última posición conocida, visible en el mapa del admin). El
  chofer bloqueado no puede enviar GPS nuevo.
- **Pagos:** `pago_estado` y el pago del cliente no cambian. `pago_chofer` lo cobra quien finaliza el viaje; **una
  liquidación parcial al chofer anterior es una decisión pendiente** (hoy, manual).
- **Sin vuelta atrás accidental:** desde `Incidencia` ninguna ruta escribe "pendiente". "Carga retirada" no es cancelable ni
  por el chofer ni por el cliente. El cambio manual de estado del admin rechaza las incidencias (§6).
- **Concurrencia:** cada paso va condicionado al chofer y al estado leídos; si otro admin actuó en el medio → 409, sin pisar.
- **Pantallas:** el admin ve las incidencias entre los activos (rojo) con "Reasignar (transbordo supervisado)" y la lista de
  choferes aprobados; el cliente la ve como viaje activo; el chat permite al cliente suspendido escribir sobre su viaje en
  incidencia (auditado); el chofer bloqueado no escribe.
- **Base:** `cargas.estado` no tiene CHECK (`docs/staging/INFORME-DIFERENCIAS-PRODUCCION.md`) y ninguna función o tarea
  programada filtra por estado (la purga de coordenadas no lo usa). Se verifica en staging antes del deploy (07 §4).

**Límites conocidos:** el chofer nuevo no confirma la asignación en la app (la coordina el admin por teléfono o chat) y no
hay paso de "foto de transbordo" (puede subir evidencias en "Carga retirada"). No está resuelto el cierre de una incidencia
**sin** reasignar (devolución al origen, siniestro, decomiso): queda en `Incidencia` hasta decidirlo. Con el módulo de
empresas activo, el índice `cargas_un_viaje_empresa_activo_por_chofer` (fase 1) podría rechazar la reasignación si el chofer
nuevo ya tiene un viaje empresarial activo (hoy 500 → convertir en 409 en la fase 6) y la reasignación debería registrarse
también en `viaje_asignaciones`.

## 2. Otros caminos que devolvían o destruían viajes (corregidos)

1. **`PATCH /api/admin/cargas/estado`** aceptaba cualquier texto sobre cualquier carga, sin auditoría (permitía devolver a
   "pendiente" una carga retirada, marcar en curso una carga sin chofer o reabrir un viaje finalizado y cobrado). Ahora
   (`app/lib/estadoViajeAdmin.ts`): solo los 6 estados del flujo, solo sobre un viaje en curso con chofer, nunca sobre una
   incidencia, condicionado al estado leído y auditado (`admin_estado_viaje`). Finalizar fija `hora_finalizacion`.
2. **Webhook de Mercado Pago:** un pago aprobado escribía siempre `estado: "pendiente"`. Como una carga sin pagar se publica
   y se puede aceptar, un pago tardío hacía retroceder un viaje en curso (incluso retirado). Ahora solo publica una carga
   sin chofer en estado previo a la asignación (`app/lib/pagoAprobado.ts`); en el resto solo registra el pago.
3. **Borrado físico de viajes** (`DELETE /api/admin/cargas`, "Eliminar" y "🗑️ Eliminar definitivo"): borraba cualquier viaje
   y sus paradas, y "Eliminar definitivo" además borraba **antes** el chat y los movimientos de **billetera** del viaje.
   Ahora las tres rutas (`admin/cargas`, `chat/mensajes-viaje`, `admin/billetera` DELETE) aplican la misma regla
   (`motivoNoEliminable`): solo publicaciones **sin chofer ni pago**; responden 409 **antes** de borrar; el panel corta ante
   el primer rechazo (sugiere "Ocultar"); el borrado queda auditado (`eliminar_viaje`, con una foto de la carga).
   **Cambio de comportamiento:** un viaje finalizado ya no se puede borrar desde el admin, solo ocultar.

## 3. Bloqueo inmediato: verificación ruta por ruta

**Hallazgo:** 23 rutas autenticadas y 5 bibliotecas compartidas no leían el estado de la cuenta en la base. Una cuenta
**bloqueada** con sesión previa (o con el header en `legacy`) seguía leyendo viaje activo, historial, chat, billetera y
recorrido, y podía subir documentos, evidencias y vehículos o cambiar el vehículo activo. Además, un **admin** bloqueado o
eliminado seguía operando billetera, usuarios, reset de contraseña, ocultar, configuración y empresas.

**Hecho:** todas aplican la regla de la base (`motivoBloqueoCuenta(u, "en_curso")`: bloqueado y eliminado no operan **ni
leen**; el suspendido sigue leyendo y terminando lo suyo). Bibliotecas: `adminArchivos`, `archivosPrivados`,
`vehiculosServidor`, `autorizarAdmin` (configuración y admin de empresas) y `vueltaACasaServidor` (que pasa a la regla
"nueva": no se ofrecen viajes a suspendidos ni bloqueados). Un test recorre **cada handler** (GET/POST/PATCH/DELETE) de cada
ruta con identidad y falla si alguno no tiene su control.

**Efecto inmediato:** el bloqueo rige en la siguiente request de cualquier ruta (no depende de que venza la sesión, que es
firmada y no se puede revocar). La pantalla abierta del chofer bloqueado no se cierra sola: sus acciones reciben 403
(mejora sugerida: que `viaje-activo` detecte el 403 del sondeo y muestre el aviso).

**Suplantación en modo estricto:** en `strict`, `resolverUsuario` toma la identidad solo de un token firmado (Bearer, o
cookie con control de origen) y nunca del header; ninguna ruta lee `x-user-id` crudo, ni identidad de body o query (test).
Las rutas sin resolver son las públicas (login, altas, webhook firmado, `distancia`) y el módulo de empresas (sesión
estricta propia). `chat/mensajes-viaje` (borrado del admin) y `admin/cargas/incidencia/reasignar` se suman a las rutas
**críticas**. Riesgo residual: una sesión firmada robada vale hasta que vence (bloquear la cuenta la corta por base).

## 4. Efectos de quitar Realtime (S7)

En producción solo `cargas` y `mensajes_viaje` están publicadas, con RLS activo y **sin policies**: Supabase no entrega
cambios a la clave anon. Por eso cada pantalla ya tiene sondeo, y el código ignora los eventos vacíos. S7 no debería cambiar
nada visible. Lo que pasa si **hoy sí llegaran** eventos (se mide en staging antes de S7: `DEBUG_REALTIME_EVENT` en la
consola del panel del chofer, "CHAT SYNC status"):

| Pantalla | Para qué estaba Realtime | Respaldo | Peor demora tras S7 |
|---|---|---|---|
| Panel chofer | alarma de carga nueva / carga tomada por otro | sondeo de cargas 10 s; cercanas 2 min | alarma ≤ 10 s; si intenta aceptar una ya tomada, el servidor la rechaza |
| Viaje activo (chofer) | estado/GPS del viaje, chat | sondeo `activa` 10 s, chat 3 s, no leídos 4 s | cancelación del cliente o incidencia ≤ 10 s |
| Panel cliente | estado y GPS del chofer, chat | viajes 5 s, chat 3–4 s | seguimiento ≤ 5 s |
| Admin | viajes y resumen de chat | 30 s, solo con la pestaña visible y actividad en los últimos 10 min | **≤ 30 s; sin sondeo tras 10 min de inactividad** |
| Notificaciones | sonido de chat dentro de la app | el mismo sondeo | no hay push (FCM): con la app en segundo plano no se notifica, ni antes ni después |

**Recomendación (no implementada):** si la supervisión de incidencias necesita reacción rápida, sondear el resumen de chat
del admin cada 10 s, o mantener el sondeo aunque no haya actividad. Push real (FCM) es un proyecto aparte.

## 5. Compatibilidad `fix/fase0-contencion` ↔ `feat/empresas-fase1`

Simulación **fuera del repo** (copia del árbol actual + archivos de fase 0 en el scratchpad; sin merge, sin tocar ramas):

- La rama de fase 0 **solo agrega archivos** (SQL C3–C5 y rollbacks, verificaciones, inventario y regresión anon, test,
  doc). No modifica código de la app. Único archivo común: `docs/seguridad/02-DISENO-Y-CAMBIOS.md` (+1 línea; esta rama no
  lo cambió). **Sin conflictos de texto.**
- Tests de fase 0 contra el código actual: **53/55**. Fallan solo los 2 de inventario, como estaba previsto:
  **faltan 0** consultas (el navegador no hace ninguna consulta anon que C2–C5 no contemplen) y **sobran 16** (las de
  `vehiculos`, `documentacion_chofer`, `paradas_viaje`, incluida la R24 UPDATE, y `viaje_evidencias`, que el navegador ya no
  hace; y `SubirDocumentacion.tsx` ya no usa la anon). Ajuste necesario: borrar esas 16 entradas.
- **C4 (12 columnas de `usuarios` para anon):** las 8 lecturas de `usuarios` que quedan en el navegador piden solo columnas
  de la lista (admin: batería/señal; historial: nombre/teléfono/vehículo; panel chofer: online, navegador, vehículo activo,
  categoría; panel cliente; viaje activo: navegador). Ninguna usa `select("*")`.
- **C2 (UPDATE anon de `usuarios`):** el navegador ya no escribe en **ninguna** tabla con la anon.
- **C3 (filas de admins):** ninguna pantalla lee admins con la anon.
- **C5A:** las altas (incluidas las de empresas) insertan con service_role.
- **C5B ↔ S4/S6:** C5B exige que existan `viaje_evidencias_select` y las policies SELECT/UPDATE de paradas. Si S4 o S6
  fueran antes, C5B se **revierte sola** (no rompe nada, pero confunde): orden C5B → S4 → S6.
- **Regresión anon (`regresion-anon.mjs`):** R24 y las lecturas de vehículos, documentos, evidencias y paradas pasan de
  "sigue funcionando" a "cerrado" cuando se apliquen S1–S6: hay que agregarlas a `--aplicadas`.
- **Seguridad:** C2–C5 y S1–S7 se complementan (fase 0 cierra `usuarios` y los INSERT anon; S cierra el resto). Ninguna
  reabre lo que cierra la otra; los rollbacks restauran exactamente el estado previo de cada una (orden inverso).

## 6. La mutación no detectada

Era `estadoCuenta.ts`: agregar `if (estado === "bloqueado") return null;` **después** de `if (op === "en_curso") return
null;`. Es una **mutación equivalente**: la línea agregada es inalcanzable, porque el `return MENSAJE_BLOQUEADA` para
`bloqueado` está antes. Ninguna prueba puede detectarla y no hace falta mejorarla. La mutación que sí importa (quitar o
mover el control de `bloqueado` después de `en_curso`) se detecta.

Esta ronda: **67/68** (las 5 sobrevivientes de la primera pasada sobre el código nuevo eran huecos reales de prueba y se
reforzaron: mensaje de incidencia, chofer anterior reactivado, estados ya asignados con datos inconsistentes, el `return`
409 del borrado, control **por handler** y no por archivo). El refuerzo por handler encontró 2 rutas reales sin control
(`POST chofer/documentacion` y `POST chofer/vehiculos`), ya corregidas.

## 7. Pruebas

`app/lib/incidenciasBloqueo.test.mjs` (17) + ajustes en `cierreParadasRealtime`, `pollingVisible` y `vueltaACasa`.
`npm test` 518/518 · `tsc` sin errores · suite `scripts/staging` 496 pasan, 0 fallan, 51 omitidas · mutaciones 67/68.
