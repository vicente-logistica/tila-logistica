# Plan de implementación: fase 0, autenticación E4–E6 y migraciones S1–S7

> **Estado (2026-10-11, actualizado):** Etapa 0 **hecha** en local: auditoría `176d535`, merge de `fix/fase0-contencion`
> `7b7a75e` (sin conflictos), inventario anon `53a9b3d`; `npm test` 541/541. Nada pusheado ni desplegado; no se ejecutó SQL
> ni se tocó Supabase, Vercel, staging ni producción. Cada paso de este documento **requiere autorización explícita**.
>
> **Staging = proyecto Supabase `tila-staging` (organización separada) + la app levantada EN LOCAL con
> `scripts/staging/levantar-staging.mjs`** (3 instancias en 127.0.0.1–3, modos legacy/dual/strict). No hace falta push,
> deploy ni Vercel para staging. Aislamiento verificado sin red (2026-10-11): `levantar-staging --check` OK y
> `verificar-entorno --local` 19 PASS / 0 FAIL; ninguna URL ni clave de Supabase coincide con producción. Única variable
> compartida: `GOOGLE_SERVER_API_KEY` (comparte cuota con producción, no datos).
> Complementa `03-FASE0-CONTENCION.md` (rama de fase 0), `05-CIERRE-VEHICULOS-DOCUMENTACION.md` y `06-REVISION-FINAL-PRE-FASE5.md`.

## 1. Inventario de lo que se despliega

| Id | Qué cierra | Dónde | Rollback |
|---|---|---|---|
| C1 | `/api/admin/reset-password` | Firewall de Vercel (**ya aplicada** en producción) | desactivar la regla |
| C2 | UPDATE anon de `usuarios` (incluido `rol`) | `20260929_restringir_update_anon_usuarios.sql`. **Ya aplicada en producción** (comparación del 2026-10-11); falta en staging | `rollbacks/20260929_…` |
| C3 | anon ve filas de admins | `20261009_ocultar_admins_lectura_anon.sql` (rama fase 0) | sí |
| C4 | anon lee columnas sensibles de `usuarios` (queda en 12 columnas) | `20261009_usuarios_columnas_lectura_anon.sql` (rama fase 0) | sí |
| C5A | INSERT anon en `usuarios` | `20261009_quitar_insert_anon_usuarios.sql` (rama fase 0) | sí |
| C5B | INSERT anon en evidencias y paradas | `20261009_quitar_insert_anon_evidencias_paradas.sql` (rama fase 0) | sí |
| S1 | lectura anon de `vehiculos` | `20261010_cerrar_lectura_anon_vehiculos.sql` | sí |
| S2 | lectura anon de `documentacion_chofer` | `20261010_cerrar_lectura_anon_documentacion_chofer.sql` | sí |
| S3 | buckets públicos de documentos y vehículos | `20261010_buckets_privados_choferes_vehiculos.sql` | sí |
| S4 | lectura y alta anon de `viaje_evidencias` | `20261011_cerrar_acceso_anon_viaje_evidencias.sql` | sí (solo la lectura) |
| S5 | (nueva) tabla `auditoria_operaciones`, solo service_role | `20261011_auditoria_operaciones.sql` | sí (solo si está vacía) |
| S6 | lectura, alta y modificación anon de `paradas_viaje` | `20261012_cerrar_acceso_anon_paradas_viaje.sql` | sí (lectura + actualización) |
| S7 | `cargas` y `mensajes_viaje` en la publicación de Realtime | `20261012_quitar_tablas_realtime_publico.sql` | sí |
| R1 | Broadcast/Presence públicos de Realtime | Panel de Supabase → Realtime → Settings: desactivar *Allow public access* | volver a activarlo |
| E4 | emisión de sesión firmada | `TILA_SESSION_SECRET` (≥ 32 caracteres, distinto por entorno). Staging: ya está en `.env.staging`. Producción: Vercel | quitar la variable |
| E5 | medición de dependencia del header | `TILA_AUTH_MODE=dual` (staging: instancia `dual` del launcher; producción: Vercel) | `legacy` |
| E5b | rutas críticas solo con sesión firmada | `TILA_AUTH_MODE_CRITICAS=strict` | quitar la variable |
| E6 | todas las rutas solo con sesión firmada | `TILA_AUTH_MODE=strict` (staging: instancia `strict`) | `dual` |
| F1 | límite de intentos en rutas públicas | Firewall de Vercel (por diseñar) | desactivar |

**Rutas críticas (E5b):** las 10 de `/api/admin/*` que usan el resolver (incluidas `admin/cargas/liberar` y
`admin/cargas/incidencia/reasignar`), el borrado de chat del admin (`chat/mensajes-viaje`), pagos
(`mercadopago/crear-preferencia`), billetera (`chofer/billetera`, `chofer/billetera/acreditar`) y cambios de estado de viajes
(`cargas/aceptar`, `estado`, `cancelar-chofer`, `cancelar-cliente`, `publicar`, `republicar`, `evidencia`,
`paradas/completar`). `TILA_AUTH_MODE_CRITICAS` solo puede **endurecer** (nunca afloja lo que diga `TILA_AUTH_MODE`).

**Sin migración (código):** estado de viaje `Incidencia` y reasignación supervisada, cambio manual de estado del admin
restringido, borrado de viajes solo sin chofer ni pago, webhook que no hace retroceder viajes, bloqueo inmediato en todas las
rutas (detalle en `08-AUDITORIA-PRE-MERGE-FASE0.md`). Requiere que `cargas.estado` siga sin CHECK (se verifica en §4).

## 2. Reglas que no se negocian

1. **Staging primero, siempre.** Nada llega a producción sin haber pasado su verificación en staging.
2. **Código antes que base.** El código de `feat/empresas-fase1` debe estar desplegado (y las pestañas viejas recargadas)
   antes de S1–S7: las versiones viejas leen esas tablas con la anon.
3. **Una migración por vez**, cada una con su `NOTICE … OK`, su verificación y su ventana de observación.
4. **Orden de base (definitivo, 2026-10-11):** S5 → C2 → C3 → C4 → C5A → C5B → S1 → S2 → S3 → S4 → S6 → S7 → R1.
   C2 ya está en producción: en staging va **primero**, como paridad (Paso 1.2); en producción el orden arranca en S5 → C3.
   - S5 primero: es aditiva (tabla nueva solo para service_role), no depende de nada y deja auditados desde el primer día
     los bloqueos, incidencias, reasignaciones y borrados (sin ella van a los logs `[auditoria]`).
   - C2 exige el código de `/api/chofer/estado` desplegado (ya está en `main` y en esta rama).
   - C4 exige que el navegador lea solo las 12 columnas: verificado en esta rama (08 §5).
   - C5B verifica que existan las policies que S4 y S6 eliminan: si S4/S6 fueran antes, C5B se revierte sola (no hace falta).
   - S1–S4 y S6 exigen el código de esta rama desplegado (el navegador ya no lee esas tablas ni buckets).
   - S7 y R1 no tienen dependencias de base; van al final para medir antes el comportamiento de Realtime.
5. **Rollback en orden inverso.** Volver el código a una versión anterior (Instant Rollback de Vercel) **exige** revertir
   antes las migraciones S que esa versión necesitaba abiertas (ver §6).
6. **Nunca borrar datos.** Ninguna migración borra filas; el rollback de S5 se niega si la auditoría tiene filas.

## 3. Etapa 0 — Integración local (HECHA, 2026-10-11)

1. ✅ Merge local de `fix/fase0-contencion` (`7b7a75e`), sin conflictos.
2. ✅ Inventario anon (`53a9b3d`): quitadas las 16 entradas obsoletas (R09–R24); quedan R01–R08, solo `usuarios`.
3. ⏸ No hecho (no bloquea): la regresión anon tiene pruebas X solo para C2–C5. S1–S7 se verifican con las comprobaciones
   de la tabla de §4.
4. ✅ `npm test` 541/541, `tsc`, lint y suite de `scripts/staging` (526 pass / 0 fail / 51 skip) en verde.

## 4. Etapa 1 — Staging

**Paso 1: paridad de esquema y línea de base (staging).**

**Resultado de 1.1 (2026-10-11).** Archivos: `ESQUEMA-PRODUCCION-2026-10-11.json` y `ESQUEMA-STAGING-2026-10-11.json`, en el
Escritorio y fuera del repo. Producción se identifica por sus 4 tablas `backup_*`. En el alcance comparado (13 tablas, 201
columnas, 41 constraints, 32 índices, policies, grants, Realtime, buckets y extensiones):
- Staging **ya tiene** todas las migraciones de `main` entre `20260725` y `20261002`: geo de `cargas`,
  `configuracion_plataforma` (comisiones, radio, vuelta a casa), documentos legales, función de purga y `pg_cron`.
- Única diferencia: **C2 está aplicada en producción y no en staging** (policy `anon_update_usuarios_permisivo` y
  UPDATE/DELETE/TRUNCATE de anon y authenticated sobre `usuarios`).
- `cargas.estado` no tiene CHECK ni triggers en ninguno de los dos entornos (sirve para `Incidencia`). Los únicos CHECK
  de `cargas` son de coordenadas.
- No visible por ser solo estructura: el job de `pg_cron`, las filas de `documentos_legales` y la fila de
  `configuracion_plataforma`.

| # | Acción | Quién / dónde | Escribe | Si falla o hay que revertir |
|---|---|---|---|---|
| 1.1 | ✅ `LEER-ESQUEMA-PRODUCCION.sql` en producción y staging + `comparar-esquema-staging.mjs` | Usuario (SQL) + local | No | — |
| 1.2 | **C2 en staging** (`20260929_restringir_update_anon_usuarios.sql`), procedimiento abajo | SQL Editor de staging | Sí (solo permisos) | `rollbacks/20260929_restringir_update_anon_usuarios.rollback.sql` |
| 1.3 | Repetir la lectura de staging + comparador → **sin diferencias** con producción | Usuario + local | No | Volver a 1.2 |
| 1.4 | `node --env-file=.env.staging scripts/staging/verificar-entorno.mjs --remoto` (clave ↔ proyecto, solo lectura) | Local | No | FAIL → no seguir |
| 1.5 | Seed: `node --env-file=.env.staging scripts/staging/seed/aplicar.mjs` (dry-run) y luego `… --aplicar --confirmar=<ref-staging>.supabase.co` | Local → staging | Sí (solo filas ficticias) | `… --aplicar --reset --confirmar=…` borra solo filas del seed |
| 1.6 | `node --env-file=.env.staging scripts/staging/levantar-staging.mjs` (build + 3 instancias locales; E4 ya activo: `TILA_SESSION_SECRET` está en `.env.staging`) | Local | No | Ctrl+C |
| 1.7 | Línea de base: `regresion-anon.mjs --aplicadas=C2` (primero sin `--escrituras`; X-C2 escribe y requiere el seed), recorrida de §8 en `http://127.0.0.1:3131` (legacy), y Realtime: consola abierta en el panel del chofer, publicar una carga y ver si aparece `DEBUG_REALTIME_EVENT` (esperado: no) | Local | Sí (viajes ficticios de §8) | `limpiar-pruebas.mjs` |

**Criterio para pasar al Paso 2:** 1.3 sin diferencias, 1.4 PASS, regresión con todas las R en PASS y la recorrida de §8 sin
errores (salvo pagos si no hay credenciales sandbox, y la reasignación, ver §9).

**Procedimiento de 1.2 (C2 en staging).** C2 no trae `BEGIN/COMMIT` ni verificación propia: se envuelve.
1. Confirmar en la URL del dashboard el ref de staging `givvbdfieqobcpjuecgt`. Producción (`imbtepvdscdtpxkleihi`) **no**:
   allí C2 ya está.
2. Correr `docs/seguridad/fase0/VERIFICAR-ESTADO-PREVIO.sql` (solo lectura). Filas 2 y 3 (C2) deben dar `ok = true`.
3. En **New query**, pegar `BEGIN;` + el contenido de la migración + `COMMIT;` y ejecutar. Esperado: "Success. No rows
   returned". Si hay error, el `BEGIN` deshace todo.
4. Correr `docs/seguridad/fase0/VERIFICAR-ESTADO-POSTERIOR.sql`. Filas BASE (1), C2 (2, 3) y CONTROL (13) deben dar
   `ok = true`. Las de C3–C5 dan `false` (todavía no aplicadas: es lo esperado).
5. Repetir 1.3.
Efecto en la app: ninguno esperado. Producción ya funciona con C2; el navegador no escribe en `usuarios` (online y
batería van por `PATCH /api/chofer/estado` con service_role), y `authenticated` no se usa (sin Supabase Auth).

**Paso 2: S5** (primera migración de seguridad; aditiva, sin dependencias): pegar
`20261011_auditoria_operaciones.sql` (trae su `BEGIN/COMMIT` y aborta si queda mal) → bloquear un chofer de prueba desde
el admin → fila `cuenta_bloquear` en `auditoria_operaciones`. Revertir: `rollbacks/20261011_auditoria_operaciones.rollback.sql`
(se niega si la tabla tiene filas; sin la tabla el código sigue y audita en logs). Después, la tabla siguiente.

**Android contra staging:** el launcher escucha solo en loopback, así que el APK no llega. Se resuelve después del Paso 2
(instancia en la IP de la red local); no bloquea la base.

**Base de staging (requiere autorización: SQL en staging), una por vez:**

| Paso | Antes | Aplicar | Verificar | Si falla |
|---|---|---|---|---|
| S5 | — | migración | bloquear un chofer de prueba → fila `cuenta_bloquear` en `auditoria_operaciones` | rollback (si vacía) |
| C2–C5 | `VERIFICAR-ESTADO-PREVIO.sql` | cada migración | `VERIFICAR-ESTADO-POSTERIOR.sql` + regresión R/X | su rollback |
| S1, S2 | — | migración | anon: `select` vacío/denegado; panel chofer y cliente ven vehículos/documentos | rollback |
| S3 | — | migración | URL `…/object/public/…` → 400; subida anónima denegada; documentos firmados abren | rollback |
| S4 | C5B aplicada | migración | anon no lee ni crea evidencias; admin ve evidencias con foto | rollback |
| S6 | C5B aplicada | migración | anon no lee ni modifica paradas; paneles muestran paradas; chofer completa una parada | rollback |
| S7 | — | migración | chat, paneles y alarma de cargas siguen actualizando (polling); anon no recibe eventos | rollback |
| R1 | S7 | panel de Supabase | un cliente anon no puede unirse a un canal Broadcast | reactivar |

Tras **cada** paso: repetir los flujos de §8 que tocan esa tabla y revisar los logs de Supabase (sin errores de
service_role ni de Storage `sign`). Ensayo de **rollback y reaplicación** de cada migración en staging.

**Autenticación en staging (sin Vercel: las instancias `dual` y `strict` del launcher; `TILA_AUTH_MODE_CRITICAS` se agrega al entorno del launcher):**
1. **E5** `TILA_AUTH_MODE=dual` — 48 h mínimo. Medir `[auth-migracion]` en los logs: requests que todavía llegan solo con
   header (`sesion=ausente`) o con sesión de **otra** cuenta (`sesion=DISTINTA`, siempre investigar).
2. **E5b** `TILA_AUTH_MODE_CRITICAS=strict` — `curl` con solo `x-user-id` a una ruta crítica → 401; el resto sigue igual.
3. **E6** `TILA_AUTH_MODE=strict` — §8 completo; `curl` con solo `x-user-id` → 401 en todas las rutas con identidad.

## 5. Etapa 2 — Producción

Mismo orden que staging, con más espera entre pasos. **Cada línea es una autorización separada.**

1. Deploy del código integrado con `TILA_SESSION_SECRET` (E4), modo `legacy`. Observar 24–48 h (cookies emitidas en cada
   login; ningún error nuevo).
2. S5 (auditoría).
3. Fase 0: C3 → C4 → C5A → C5B (C2 ya aplicada), con verificación previa/posterior y 24 h entre C4 y la siguiente.
4. S1 → S2 → S3 → S4 → S6 → S7 → R1, uno por día hábil, en horario de baja actividad, con alguien mirando el panel admin y
   los logs.
4. E5 (`dual`) — medir al menos 7 días: la app guarda la sesión en `localStorage` por tiempo indefinido, así que habrá
   usuarios (sobre todo choferes en Android) que no inician sesión desde antes de E4 y no tienen cookie.
5. E5b (`TILA_AUTH_MODE_CRITICAS=strict`) cuando `[auth-migracion] sesion=ausente` en rutas críticas sea ~0. Quien no tenga
   cookie ve "volvé a iniciar sesión" al pagar, cobrar o cambiar el estado de un viaje.
6. E6 (`strict`) cuando la métrica sea ~0 en todas las rutas.
7. F1: límites de intentos en el Firewall (login, altas, `distancia`, invitaciones).

## 6. Matriz de reversión

| Si hay que revertir… | Hacer | Orden |
|---|---|---|
| E6 / E5b / E5 | volver la variable al valor anterior y redeploy | inmediato, sin tocar la base |
| una migración S o C | su rollback (deja exactamente el estado previo, nunca más permisos) | inverso al de aplicación |
| el **código** a una versión anterior a este trabajo | primero rollbacks **S7 → S1** que esa versión necesita abiertos (vehículos, documentos, buckets, evidencias, paradas); recién después el Instant Rollback | base primero, código después |
| el código a una versión de este mismo trabajo | Instant Rollback directo | — |

S5 no bloquea ningún rollback de código (si la tabla no existe, la auditoría queda en logs `[auditoria]`).

## 7. Pruebas locales que respaldan cada paso

| Archivo | Cubre |
|---|---|
| `supabase/tests/fase0Contencion.test.mjs` (rama fase 0) | C2–C5: estructura, guardas, rollbacks exactos, inventario |
| `app/lib/seguridadVehiculos.test.mjs`, `cierreArchivos.test.mjs` | S1–S3, vehículos y documentos por el servidor |
| `app/lib/revisionFinal.test.mjs` | identidad de todas las rutas, cuentas suspendidas, S4, S5 |
| `app/lib/cierreParadasRealtime.test.mjs` | bloqueo inmediato, liberar viajes, chat de suspendidos, paradas por el servidor, S6, S7, rutas críticas (E5b) |
| `app/lib/incidenciasBloqueo.test.mjs` | incidencia y reasignación supervisada, estado manual del admin, borrado de viajes/chat/billetera, webhook, bloqueo en **cada handler** |
| `scripts/staging/**` | herramientas de staging (guardas anti-producción, regresión anon) |

Mutaciones: 16/16 (revisión final), 31/32 (cierre de paradas) y 67/68 (auditoría pre-merge). La restante es una mutación
equivalente (línea inalcanzable, ver 08 §6).

## 8. Verificaciones funcionales (staging; en producción, una selección por paso)

**Web**
- [ ] Login de cada rol → cookie `tila_sesion` HttpOnly/Secure/SameSite=Lax.
- [ ] Cliente: cotizar, publicar con paradas intermedias, pagar (sandbox), ver chofer, vehículo y **paradas**, historial con
      paradas, cancelar. (Pagos solo si `.env.staging` tiene credenciales sandbox `TEST-…`; hoy no las tiene.)
- [ ] Chofer: cargas disponibles **con sus paradas**, aceptar, avanzar estados, GPS, **completar cada parada** (hora del
      servidor), evidencias con foto, finalizar, cobrar.
- [ ] Admin: viajes con paradas, evidencias, documentos, aprobar, suspender, **bloqueo inmediato** (pide motivo, avisa viajes
      en curso), reactivar.
- [ ] **Liberar** antes del retiro → vuelve a disponibles. **Liberar** con la carga retirada → `Incidencia` (no aparece en
      disponibles; el cliente la ve; el admin la ve en activos con la última posición) → *(en suspenso hasta implementar la decisión 3, §9)* **Reasignar** a un chofer aprobado →
      sigue en "Carga retirada" con el chofer nuevo, que no puede cancelarla y la termina y cobra. Auditoría:
      `abrir_incidencia`, `reasignar_incidencia`.
- [ ] Botones de estado del admin: no aparecen en una incidencia ni en viajes sin chofer; "pendiente" no existe.
- [ ] "Eliminar" / "Eliminar definitivo" de un viaje con chofer, finalizado o pagado → rechazado **sin borrar nada** (chat y
      billetera intactos); de una publicación sin chofer ni pago → se borra y queda `eliminar_viaje`.
- [ ] Pago sandbox aprobado **después** de que un chofer aceptó la carga → el viaje no retrocede a "pendiente".
- [ ] Chofer suspendido con sesión abierta: no se pone en línea ni acepta; termina su viaje (estados, GPS, paradas,
      evidencias, cobro); escribe en el chat de ese viaje; no escribe en el chat de un viaje no iniciado.
- [ ] Chofer bloqueado con sesión abierta: no puede avanzar el viaje, ni GPS, ni paradas, ni chat, ni leer viaje activo,
      historial, billetera o documentos, ni subir archivos o vehículos; no inicia sesión. Admin bloqueado: ninguna ruta de admin.
- [ ] Cliente suspendido: no inicia sesión nueva; con sesión firmada ve historial y cancela (auditado); no cotiza/publica/paga;
      escribe solo en chats de viajes en curso.
- [ ] Filas de `auditoria_operaciones`: `cuenta_suspender`, `cuenta_bloquear` (con motivo), `liberar_viaje`, `chat_mensaje`,
      `cancelar_carga`, `ver_historial`.
- [ ] Titular suspendido o bloqueado: su empresa aprobada queda suspendida.
- [ ] Sin cookie / cookie de otra cuenta: aviso de sesión, ningún dato ajeno. En E5b/E6, `curl` con solo `x-user-id` → 401.
- [ ] Tras S7: el chat sigue llegando (≤ 4 s), el panel del cliente (≤ 5 s), la alarma de cargas nuevas del chofer (≤ 10 s).

**Android (APK apuntando a staging)**
- [ ] La sesión persiste al cerrar y reabrir la app (cookie del WebView).
- [ ] Viaje completo con GPS en segundo plano, **completar paradas**, evidencias con la cámara, cobro.
- [ ] Documento firmado se abre; sesión vencida → aviso → /login sin cerrar la app.
- [ ] Chofer sin cookie (sesión iniciada antes de E4) en E5b: al cobrar o cambiar estado ve "volvé a iniciar sesión" y, tras
      reingresar, completa la operación.
- [ ] Notificaciones de chat (polling) con la app en primer plano.

## 9. Qué queda listo y qué necesita autorización

**Listo en local (sin ejecutar):** código de todo lo anterior; migraciones y rollbacks C2–C5 (rama fase 0) y S1–S7; tests;
este plan; auditoría previa al merge (`08-AUDITORIA-PRE-MERGE-FASE0.md`).

**Decisiones de negocio (tomadas el 2026-10-11, SIN implementar):** (1) viaje reasignado: no pagar automáticamente al
chofer anterior; registrar el tramo realizado y compensación resuelta por administración, sin pagos duplicados; (2) cierre
administrativo de incidencias por causa documentada, sin borrar nada; (3) el chofer nuevo **acepta** la reasignación y hasta
entonces la custodia sigue en el anterior. **La reasignación actual asigna sin aceptación y contradice (3):** en staging no se
usa (la verificación de §8 queda en suspenso) y **no puede llegar a producción** sin implementar (3) o desactivar el botón.
No bloquea los pasos de base ni de autenticación.

**Necesita tu autorización, cada uno por separado:** cada SQL en staging (Paso 1.2 = C2, seed, S5 y siguientes); cambio de
Realtime en el panel de staging; luego, cada paso de producción (incluye push y deploy en Vercel); reglas F1 del Firewall;
merge a `main`.
