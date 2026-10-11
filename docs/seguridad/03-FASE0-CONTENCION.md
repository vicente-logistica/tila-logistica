# Fase 0 · Contención C1–C5

Medidas de contención **independientes y reversibles** que se aplican antes de migrar las rutas a sesión firmada.
Contexto y orden general: plan de Fase 0 (etapas 0–3). Diseño de la autenticación: [02-DISENO-Y-CAMBIOS.md](02-DISENO-Y-CAMBIOS.md).

> **Estado (2026-10-09):** C1 aplicada en producción. C2–C5 **preparadas y probadas solo localmente**: ningún SQL se
> ejecutó en staging ni en producción. Rama `fix/fase0-contencion`, sin commits.

## 1. Las medidas

| # | Qué cierra | Archivo | Rollback | Riesgo |
|---|---|---|---|---|
| **C1** | `/api/admin/reset-password` (toma de cuentas) | Regla del Firewall de Vercel *"TILA - Bloqueo temporal reset password"*: Path Equals `/api/admin/reset-password` → Deny | Desactivar la regla | Muy bajo: el admin no puede resetear contraseñas mientras dure |
| **C2** | La anon puede MODIFICAR `usuarios` (incluido `rol`: volverse admin) | `supabase/migrations/20260929_restringir_update_anon_usuarios.sql` (ya existía) | `supabase/rollbacks/20260929_restringir_update_anon_usuarios.rollback.sql` | Bajo: el código que la reemplaza (`/api/chofer/estado`) está en producción desde el PR #8 |
| **C3** | La anon ve las filas de administradores (paso 1 de la cadena de toma de cuentas) | `supabase/migrations/20261009_ocultar_admins_lectura_anon.sql` | `supabase/rollbacks/20261009_ocultar_admins_lectura_anon.rollback.sql` | Bajo: ninguna pantalla lee admins con la anon |
| **C4** | La anon lee password, email, DNI, CUIT, CBU, rol… | `supabase/migrations/20261009_usuarios_columnas_lectura_anon.sql` | `supabase/rollbacks/20261009_usuarios_columnas_lectura_anon.rollback.sql` | Medio: si alguna consulta pide una columna fuera de las 12, esa pantalla falla (cubierto por la regresión R y por el test estático) |
| **C5A** | La anon puede CREAR usuarios salteando el registro | `supabase/migrations/20261009_quitar_insert_anon_usuarios.sql` | `supabase/rollbacks/20261009_quitar_insert_anon_usuarios.rollback.sql` | Muy bajo: el registro usa service_role |
| **C5B** | La anon puede crear evidencias y paradas falsas | `supabase/migrations/20261009_quitar_insert_anon_evidencias_paradas.sql` | `supabase/rollbacks/20261009_quitar_insert_anon_evidencias_paradas.rollback.sql` | Muy bajo: evidencias y paradas se crean por la API con service_role |

Las 12 columnas que C4 deja legibles para **anon y authenticated** (ninguna otra, ni `select=*`): `id, nombre, telefono,
vehiculo, tipo_vehiculo, vehiculo_activo_id, bateria_nivel, bateria_cargando, ultima_senal_at, online, navegador_preferido,
categoria_legal`. Para authenticated no cambia nada visible: no tiene policy de SELECT en `usuarios` y sigue sin ver filas.
**`telefono` queda expuesto a propósito** (lo usan el historial y el panel del cliente) hasta la etapa 13.

Todas las migraciones y rollbacks:
- corren en **una transacción**;
- tienen una **guarda** previa que aborta sin tocar nada si la base no está en el estado esperado;
- tienen una **verificación** posterior dentro de la misma transacción (si falla, se revierte todo);
- son **idempotentes** (aplicarlas dos veces no cambia nada).

Los rollbacks de C5A, C5B y C2 recrean las policies con el **texto exacto** de la foto de producción
(`docs/staging/sql/05-rls-policies.sql`); lo comprueba `supabase/tests/fase0Contencion.test.mjs`.
El rollback de C2 restaura UPDATE (lo funcional) pero **no** DELETE/TRUNCATE (ningún flujo los usa y TRUNCATE ignora RLS);
la línea para el estado exacto queda comentada.

**Los rollbacks nunca otorgan más que el estado previo a su migración** (lo comprueba el test estático: los únicos GRANT son
`UPDATE` en C2 y `SELECT` de tabla en C4, a `anon, authenticated`; sin `ALL`, sin `PUBLIC`, sin `GRANT OPTION`). Además, los de
C2, C3 y C4 tienen una **guarda de estado**: solo actúan si la base está exactamente como la deja su migración; si ya está revertida
no hacen nada, y en cualquier otro estado (p. ej. una etapa posterior que endureció más) **abortan** sin tocar nada. Los de C5A y
C5B solo recrean una policy si no existe, con su texto exacto. **Usar cada rollback solo para deshacer su propia migración.**

La guarda del rollback de C3 compara con el texto exacto con que Postgres guarda la condición
(`(COALESCE(rol, ''::text) <> 'admin'::text)`). Si en staging lo guardara distinto, el ensayo de rollback (paso 6) aborta sin
tocar nada y se ajusta el texto antes de producción.

**Dependencias:** ninguna medida depende de otra. Única interacción: C3 usa la columna `rol` en la condición de la policy y
C4 le quita a la anon el permiso de leer `rol`. Postgres no exige ese permiso para evaluar una policy, pero **se verifica en
staging** corriendo la regresión con `--aplicadas=C3,C4` antes de llevar ambas a producción.

**Integración con `feat/empresas-fase1`:** C5B va antes que S4 (`viaje_evidencias`) y S6 (`paradas_viaje`), que borran las
mismas policies y además revocan los permisos de tabla. Si se revierte C5B con S4/S6 ya aplicadas, la policy de INSERT vuelve
pero sin permiso de tabla, así que no reabre nada. Los rollbacks van siempre en orden inverso; orden completo en
`07-PLAN-DESPLIEGUE-SEGURIDAD.md` §2.

## 2. Herramientas

| Archivo | Para qué | ¿Se conecta? |
|---|---|---|
| `docs/seguridad/fase0/VERIFICAR-ESTADO-PREVIO.sql` | Confirma, antes de aplicar, que la base sigue como en la foto de producción. Una fila por chequeo con `ok` | Lo corre el usuario en el SQL Editor (solo lectura de catálogos) |
| `docs/seguridad/fase0/VERIFICAR-ESTADO-POSTERIOR.sql` | Confirma que cada medida aplicada quedó bien | Ídem |
| `scripts/staging/smoke/consultas-anon-frontend.mjs` | Inventario de las consultas anon del navegador (fuente única). Tras integrar con `feat/empresas-fase1` quedan 8 (R01–R08, todas lecturas de `usuarios`): R09–R24 pasaron a la API del servidor | No |
| `scripts/staging/smoke/regresion-anon.mjs` | Regresión contra **staging**: R (las consultas del inventario siguen funcionando) y X (lo cerrado está cerrado) | Sí, **solo staging** (guardas abajo) |
| `scripts/staging/smoke/regresion-anon.test.mjs` | Tests locales del script anterior con un Supabase falso | No |
| `supabase/tests/fase0Contencion.test.mjs` | Test estático (entra en `npm test`): estructura de migraciones/rollbacks, columnas coherentes, verificaciones de solo lectura, y que el inventario coincida con el código | No |

Ambos SQL de verificación pasan el auditor `scripts/staging/auditar-sql-solo-lectura.mjs` (una sentencia SELECT, solo catálogos).

### Guardas de `regresion-anon.mjs`
1. Configuración validada **antes** de abrir cualquier conexión (la misma de V3): `TILA_ENTORNO=staging`, URL exacta
   `https://<ref>.supabase.co`, ref declarado y distinto del de producción, claves con el rol y el proyecto correctos.
2. **Huella de staging** leída con la service_role antes de cualquier prueba: no existe `backup_usuarios_20260614` (solo existe en
   producción), todos los usuarios tienen email `@tila-staging.invalid` (como mucho 200) y existe el admin ficticio del seed.
   Si algo no cierra, no se ejecuta **ninguna** prueba (código 2).
3. **Escrituras** solo con `--escrituras` **y** `TILA_REGRESION_ESCRITURAS=<ref de staging>`. Solo se intentan escrituras que la medida
   debe rechazar (la app ya no escribe con la anon: R24, completar paradas, pasó a la API). Para medidas no
   declaradas en `--aplicadas`, las escrituras se saltean.
4. **Incidente:** si una escritura que debía fallar es permitida, la corrida **se detiene**, deshace lo escrito (por id + marcador
   de la corrida), deja una constancia JSON en `TILA_REGRESION_INCIDENTES_DIR` (por defecto `<tmp>/tila-regresion-anon`) y sale con
   código **4**. Esa medida **no** se lleva a producción. Si la limpieza también falla, el incidente se registra igual, con los ids
   exactos en `pendiente_manual`.
5. **Excepción a mitad de una escritura** (p. ej. se corta la red después del INSERT): la corrida se detiene igual, porque no se sabe
   si quedó algo a medias.
6. **Barrido final de restos:** si hubo escrituras, al terminar se busca con la service_role (solo lectura) cualquier fila con el
   marcador único de la corrida (`REGRESION-ANON-<corrida>`) en `usuarios`, `paradas_viaje` y `viaje_evidencias`, más el usuario
   `regresion-<corrida>@tila-staging.invalid`. Es independiente de la limpieza de cada prueba: si encuentra algo, lo lista con sus ids.

Códigos de salida: `0` OK · `1` hay FAIL, un aviso (p. ej. una restauración fallida) o un resto en staging · `2` configuración o
huella inválidas (no se probó nada) · `4` incidente. **Una corrida con restos o avisos nunca termina en 0.**

Qué pasa si la limpieza falla: todas las escrituras son sobre datos **ficticios** de un proyecto que ya pasó la huella de staging
(ninguna toca producción, porque la URL validada no puede ser la de producción y la huella exige un staging limpio). Lo que pueda
quedar se corrige reaplicando el seed de staging (es idempotente: vuelve la parada #5 a `pendiente` y la `zona_operativa` del
chofer3 a su valor; el seed no envía `completada_at`, así que si la parada #5 quedó con fecha hay que ponerla en `null` a mano) y
borrando en **staging** las filas que el barrido listó por id. Para buscarlas a mano en el SQL Editor de staging:
`select id from usuarios where nombre like 'REGRESION-ANON-%' or email like 'regresion-%@tila-staging.invalid' or zona_operativa like 'REGRESION-ANON-%';`
`select id from paradas_viaje where direccion like 'REGRESION-ANON-%';` · `select id from viaje_evidencias where evento like 'REGRESION-ANON-%';`

### Cómo se distinguen el estado previo y el posterior
- `--aplicadas` declara qué medidas están aplicadas. Las pruebas **R** esperan lo mismo en cualquier estado. Las **X de lectura**
  (C3 y C4) esperan *cerrado* si la medida está declarada y *abierto* si no: si la declaración no coincide con la base, dan FAIL.
- Las **X de escritura** (C2, C5A, C5B) solo se intentan si la medida está declarada (para no modificar datos). Si se declara una
  medida que en realidad no está aplicada, la escritura pasa y se registra como **incidente** (falla segura). El caso inverso
  (aplicada pero no declarada) lo detecta `VERIFICAR-ESTADO-POSTERIOR.sql` (paso 4 del procedimiento).

### V3 después de la contención
`v3-anon.mjs` describe el estado **previo** (policies abiertas a propósito). Después de aplicar medidas, **solo** estas pruebas de
V3 pueden dejar de dar PASS; **cualquier otro FAIL o SKIP de V3 es una regresión real**:

| Medida | FAIL esperado | SKIP esperado (dependen de una fila que ya no se crea) |
|---|---|---|
| C2 | B4 | — |
| C3 | A1, A2, A3 | — |
| C4 | A1, A2, A3 | — |
| C5A | B1, B3 | B4, B5 |
| C5B | B8, B10 | B9, B11 |

Con varias medidas, se suman; si una prueba queda en SKIP por dependencia, el SKIP prevalece (p. ej. C2 + C5A → B4 en SKIP).
El mapa está en `V3_CAMBIOS_ESPERADOS` (`regresion-anon.mjs`, y lo imprime `--listar`). Un test local corre el V3 **real** contra
el Supabase falso con cada medida y con todas juntas, y comprueba que no cambie nada fuera de este mapa.

## 3. Procedimiento en STAGING (por cada medida, de a una)

Requisitos: proyecto `tila-staging` con el esquema clonado y el **seed ficticio aplicado**, y `.env.staging` completo (las claves
nunca pasan por el chat).

1. `VERIFICAR-ESTADO-PREVIO.sql` en el SQL Editor de **staging** → la fila de la medida da `ok = true`.
2. Regresión con el estado actual: `node --env-file=.env.staging scripts/staging/smoke/regresion-anon.mjs --aplicadas=<las ya aplicadas> --escrituras` → código 0.
3. Aplicar la migración de la medida en el SQL Editor de staging → mensaje `… OK`.
4. `VERIFICAR-ESTADO-POSTERIOR.sql` → la fila de la medida da `ok = true`; BASE y CONTROL también.
5. Regresión con la medida agregada a `--aplicadas` → código 0. Si da 1 o 4: **parar**, aplicar el rollback y avisar.
6. **Ensayo de rollback:** aplicar el rollback → `VERIFICAR-ESTADO-PREVIO.sql` vuelve a dar `ok` en esa fila → regresión sin la medida → código 0.
7. Volver a aplicar la migración (paso 3) y repetir 4–5. La medida queda aplicada en staging.

Al final, con las cinco aplicadas: regresión `--aplicadas=C2,C3,C4,C5A,C5B --escrituras` → código 0; V3 → solo los cambios de
la tabla de la sección 2; y smoke manual de la app local apuntando a staging (panel chofer, panel cliente, viaje activo, admin,
historial).

## 4. Procedimiento en PRODUCCIÓN (solo con autorización explícita, una medida por día)

Orden recomendado (de mayor beneficio a mayor riesgo de interfaz): **C2 → C3 → C4 → C5A → C5B**.

1. `VERIFICAR-ESTADO-PREVIO.sql` en producción → la fila de la medida da `ok`. Si no, **no aplicar** (la base cambió desde el 19-09).
2. Aplicar la migración en el SQL Editor, en horario de poco tráfico.
3. `VERIFICAR-ESTADO-POSTERIOR.sql` → `ok` en la fila de la medida, BASE y CONTROL.
4. Smoke manual inmediato (5 minutos):
   - un chofer pasa a online y el panel muestra el vehículo activo;
   - el panel del cliente muestra al chofer asignado (nombre, vehículo, batería);
   - en un viaje activo se completa una parada;
   - el panel admin carga usuarios, viajes y evidencias;
   - el historial del cliente y el del chofer muestran nombres.
5. Monitoreo durante 24 h:
   - Supabase → Logs → API: respuestas 401/403 del rol anon sobre `usuarios`, `paradas_viaje`, `viaje_evidencias`, comparadas con los 7 días previos;
   - Supabase → Logs → Postgres: `permission denied for table usuarios` y `row-level security` nuevos;
   - Vercel: errores 5xx en `/api/chofer/estado`, `/api/usuarios/registro-*`, `/api/cargas/evidencia`, `/api/cargas/publicar`.

### Criterios de rollback (se aplica sin investigar primero)
- Cualquier paso del smoke manual falla.
- Aparecen errores 42501 sobre las tablas afectadas originados en pantallas de la app.
- Un chofer, cliente o admin reporta una pantalla vacía o un error nuevo.

Rollback: correr el archivo de `supabase/rollbacks/` de esa medida → `VERIFICAR-ESTADO-PREVIO.sql` debe volver a dar `ok` en su fila →
repetir el smoke. Después, reproducir el problema en staging antes de reintentar.

## 5. C1 — regla del Firewall de Vercel

- Nombre: *TILA - Bloqueo temporal reset password*. Condición: Request Path **Equals** `/api/admin/reset-password`. Acción: **Deny**.
- Verificada por el usuario el 2026-10-09: GET desde el navegador → HTTP 403.
- Se mantiene hasta que la ruta use sesión estricta (lote A1) y esté probada. **No se toca desde esta rama.**
- Nota: "Equals" compara la ruta exacta. Las variantes deberían quedar cubiertas igual (la query string no forma parte de
  la ruta; una barra final la redirige Next.js a la ruta sin barra, que vuelve a pasar por el Firewall; con otras mayúsculas
  la ruta no existe). Conviene **confirmarlo** con dos pedidos de prueba (`…/reset-password/` y `…/Reset-Password`): deben dar
  403, 308→403 o 404, nunca 200/401. Si no, cambiar la condición a "Starts with".
