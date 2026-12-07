-- LOTE PRODUCCION 2 · SOLO en el SQL Editor de PRODUCCIÓN (URL con imbtepvdscdtpxkleihi).
-- Cuándo: DESPUÉS de desplegar el código nuevo en Vercel y comprobar la recorrida rápida.
-- Orden: C3 → C4 → C5A → C5B. Cada migración es su propia transacción (BEGIN/COMMIT) con guardas: si una falla, el editor
-- se detiene ahí, esa no deja cambios y las anteriores quedan aplicadas. Copiar el error completo y avisar. No reintentar a ciegas.
-- Generado por scripts/produccion/armar-lotes.mjs a partir de supabase/migrations (no editar a mano).
-- Guarda de identidad: solo corre en PRODUCCIÓN (la única base con las tablas backup_*_20260614). En otra base aborta sin tocar nada.
DO $identidad$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\_%\_20260614') THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base NO es producción (no existen las tablas backup_*_20260614). No se modificó nada.';
  END IF;
END $identidad$;

-- ═══════════════════ C3 · 20261009_ocultar_admins_lectura_anon.sql ═══════════════════
-- C3 · Fase 0 de seguridad (contención) — Oculta las filas de ADMINISTRADORES a la lectura anónima de public.usuarios.
--
-- Problema: la policy "anon_select_usuarios" (to anon, using (true)) deja que cualquiera con la clave pública
-- (anon, incluida en el bundle del navegador) lea el id de un admin. Ese id, enviado como x-user-id, abre las rutas
-- /api/admin/* (toma de cuentas vía reset-password, hoy bloqueada además por la regla C1 del Firewall de Vercel).
--
-- Cambio: la MISMA policy pasa a filtrar las filas con rol = 'admin'. Nada más cambia: mismo nombre, mismo rol (anon),
-- mismo comando (SELECT), sigue siendo PERMISSIVE.
--
-- Por qué no rompe nada: ninguna pantalla lee filas de admins con la anon (inventario en
-- scripts/staging/smoke/consultas-anon-frontend.mjs: el navegador lee choferes, clientes y la fila propia del chofer;
-- el panel admin carga sus datos por la API, que usa service_role y no pasa por RLS).
--
-- Se combina con C4 (20261009_usuarios_columnas_lectura_anon.sql), que le quita a anon el permiso de leer `rol`.
-- La condición de una policy NO exige que el rol que consulta tenga SELECT sobre las columnas que la policy usa;
-- igual se VERIFICA en staging (regresion-anon.mjs con --aplicadas=C3,C4) antes de producción.
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Antes de producción: VERIFICAR-ESTADO-PREVIO.sql (docs/seguridad/fase0/) debe dar ok en la fila C3.
-- Rollback: supabase/rollbacks/20261009_ocultar_admins_lectura_anon.rollback.sql
--
-- Idempotente: si ya está aplicada, no cambia nada. Si la policy no tiene la forma esperada, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_politica integer;
  condicion text;
  n_otras integer;
BEGIN
  SELECT count(*), max(qual) INTO n_politica, condicion
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[];

  IF n_politica <> 1 THEN
    RAISE EXCEPTION 'C3 ABORTADO: no existe la policy anon_select_usuarios (SELECT, PERMISSIVE, rol anon). No se modificó nada.';
  END IF;

  IF condicion = 'true' THEN
    RAISE NOTICE 'C3: estado previo confirmado (anon_select_usuarios usa true). Se aplica el cambio.';
  ELSIF condicion LIKE '%COALESCE(rol%' AND condicion LIKE '%<>%' AND condicion LIKE '%admin%' THEN
    RAISE NOTICE 'C3: ya estaba aplicada (condición actual: %). Se reaplica sin cambios.', condicion;
  ELSE
    RAISE EXCEPTION 'C3 ABORTADO: anon_select_usuarios tiene una condición inesperada (%). No se modificó nada.', condicion;
  END IF;

  -- Las policies PERMISSIVE se combinan con OR: otra policy de SELECT abierta para anon anularía el efecto de C3.
  SELECT count(*) INTO n_otras
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname <> 'anon_select_usuarios'
     AND cmd IN ('SELECT', 'ALL') AND permissive = 'PERMISSIVE'
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n_otras > 0 THEN
    RAISE EXCEPTION 'C3 ABORTADO: hay % policy(s) PERMISSIVE de SELECT adicionales para anon en usuarios; C3 no tendría efecto. No se modificó nada.', n_otras;
  END IF;
END
$guarda$;

ALTER POLICY "anon_select_usuarios" ON public.usuarios
  USING (COALESCE(rol, '') <> 'admin');

-- Verificación dentro de la misma transacción: si el resultado no es el esperado, se revierte todo.
DO $verificacion$
DECLARE
  condicion text;
BEGIN
  SELECT qual INTO condicion
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios';
  IF condicion IS NULL OR condicion = 'true' OR condicion NOT LIKE '%admin%' THEN
    RAISE EXCEPTION 'C3 REVERTIDO: la verificación posterior falló (condición: %).', condicion;
  END IF;
  RAISE NOTICE 'C3 OK: anon_select_usuarios = %', condicion;
END
$verificacion$;

COMMIT;

-- ═══════════════════ C4 · 20261009_usuarios_columnas_lectura_anon.sql ═══════════════════
-- C4 · Fase 0 de seguridad (contención) — La anon solo puede leer 12 columnas NO sensibles de public.usuarios.
--
-- Problema: `grant all on usuarios to anon` + la policy anon_select_usuarios permiten leer TODAS las columnas:
-- password (hash), email, dni, cuit/cuit_cuil, alias_cbu_cvu, titular_cuenta, rol, licencia, antecedentes, etc.
--
-- Cambio (privilegios por columna; no toca filas, policies ni datos):
--   1. Se quita el SELECT de TABLA a anon y authenticated.
--   2. Se da a anon y authenticated SELECT solo sobre las 12 columnas que el navegador usa:
--        id, nombre, telefono, vehiculo, tipo_vehiculo, vehiculo_activo_id,
--        bateria_nivel, bateria_cargando, ultima_senal_at, online, navegador_preferido, categoria_legal
--      (inventario: scripts/staging/smoke/consultas-anon-frontend.mjs; supabase/tests/fase0Contencion.test.mjs
--       falla si algún componente empieza a leer otra columna).
--   authenticated recibe las mismas 12 por coherencia (alcance aprobado). No amplía nada: antes tenía SELECT de toda la
--   tabla, y como no hay policy de SELECT para authenticated en usuarios, sigue sin ver ninguna fila (TILA no usa
--   Supabase Auth).
--
-- Efecto en el navegador: una consulta que pida una columna fuera de la lista, o select=*, responde
-- 401/403 "permission denied for table usuarios" (42501). Por el inventario, ninguna lo hace.
-- No afecta al backend (service_role) ni a Realtime (usuarios no está en la publicación supabase_realtime).
-- Las columnas que se agreguen en el futuro NO quedan legibles para anon salvo GRANT explícito (cerrado por defecto).
--
-- Queda abierto a propósito: `telefono` (lo usan el historial y el panel del cliente). Se cierra cuando esas lecturas
-- pasen a la API (etapa 13 del plan).
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Rollback: supabase/rollbacks/20261009_usuarios_columnas_lectura_anon.rollback.sql
-- Idempotente. Si falta alguna de las 12 columnas, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  permitidas constant text[] := ARRAY['id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo', 'vehiculo_activo_id',
                                      'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online',
                                      'navegador_preferido', 'categoria_legal'];
  faltantes text;
BEGIN
  IF to_regclass('public.usuarios') IS NULL THEN
    RAISE EXCEPTION 'C4 ABORTADO: no existe public.usuarios.';
  END IF;

  SELECT string_agg(c, ', ') INTO faltantes
    FROM unnest(permitidas) AS c
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = 'public.usuarios'::regclass AND a.attname = c AND a.attnum > 0 AND NOT a.attisdropped);
  IF faltantes IS NOT NULL THEN
    RAISE EXCEPTION 'C4 ABORTADO: faltan columnas en public.usuarios: %. No se modificó nada.', faltantes;
  END IF;

  IF has_table_privilege('anon', 'public.usuarios', 'SELECT') THEN
    RAISE NOTICE 'C4: estado previo confirmado (anon tiene SELECT de tabla). Se aplica el cambio.';
  ELSE
    RAISE NOTICE 'C4: anon ya no tenía SELECT de tabla (¿ya aplicada?). Se reaplica de forma idempotente.';
  END IF;
END
$guarda$;

REVOKE SELECT ON TABLE public.usuarios FROM anon, authenticated;

GRANT SELECT (id, nombre, telefono, vehiculo, tipo_vehiculo, vehiculo_activo_id,
              bateria_nivel, bateria_cargando, ultima_senal_at, online, navegador_preferido, categoria_legal)
  ON TABLE public.usuarios TO anon, authenticated;

-- Verificación columna por columna (incluye permisos heredados de PUBLIC). Si algo no cierra, se revierte todo.
DO $verificacion$
DECLARE
  permitidas constant text[] := ARRAY['id', 'nombre', 'telefono', 'vehiculo', 'tipo_vehiculo', 'vehiculo_activo_id',
                                      'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'online',
                                      'navegador_preferido', 'categoria_legal'];
  col record;
  abiertas_de_mas text := '';
  cerradas_de_mas text := '';
BEGIN
  IF has_table_privilege('anon', 'public.usuarios', 'SELECT') OR has_table_privilege('authenticated', 'public.usuarios', 'SELECT') THEN
    RAISE EXCEPTION 'C4 REVERTIDO: anon o authenticated siguen con SELECT de tabla (¿grant a PUBLIC o por membresía?).';
  END IF;
  FOR col IN
    SELECT a.attname::text AS nombre FROM pg_attribute a
     WHERE a.attrelid = 'public.usuarios'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    IF col.nombre = ANY (permitidas) THEN
      IF NOT has_column_privilege('anon', 'public.usuarios', col.nombre, 'SELECT')
         OR NOT has_column_privilege('authenticated', 'public.usuarios', col.nombre, 'SELECT') THEN
        cerradas_de_mas := cerradas_de_mas || col.nombre || ' ';
      END IF;
    ELSE
      IF has_column_privilege('anon', 'public.usuarios', col.nombre, 'SELECT')
         OR has_column_privilege('authenticated', 'public.usuarios', col.nombre, 'SELECT') THEN
        abiertas_de_mas := abiertas_de_mas || col.nombre || ' ';
      END IF;
    END IF;
  END LOOP;
  IF cerradas_de_mas <> '' THEN
    RAISE EXCEPTION 'C4 REVERTIDO: anon/authenticated no pueden leer columnas que el navegador necesita: %', cerradas_de_mas;
  END IF;
  IF abiertas_de_mas <> '' THEN
    RAISE EXCEPTION 'C4 REVERTIDO: siguen legibles columnas sensibles (grant previo por columna o a PUBLIC): %', abiertas_de_mas;
  END IF;
  RAISE NOTICE 'C4 OK: anon y authenticated leen solo las 12 columnas permitidas.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ C5A · 20261009_quitar_insert_anon_usuarios.sql ═══════════════════
-- C5A · Fase 0 de seguridad (contención) — Retira la policy de INSERT anónimo en public.usuarios.
--
-- Problema: "anon_insert_usuarios_no_admin" (to anon, with check rol ∈ {cliente, chofer}) deja que cualquiera con la
-- clave pública cree usuarios salteando el registro de la app (validaciones, consentimientos legales, hash de contraseña).
--
-- Por qué no rompe nada: el registro NO usa la anon. /api/usuarios/registro-cliente y
-- /api/usuarios/registro-chofer-usuario insertan con service_role (que no pasa por RLS). Ningún componente del
-- navegador inserta en usuarios (inventario: scripts/staging/smoke/consultas-anon-frontend.mjs).
--
-- Solo se elimina la policy. Con RLS activo y sin policy de INSERT, el INSERT anónimo queda rechazado (42501).
-- No se toca el GRANT de INSERT (queda para una etapa posterior; sin policy no tiene efecto).
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Rollback: supabase/rollbacks/20261009_quitar_insert_anon_usuarios.rollback.sql
-- Idempotente: si la policy ya no existe, no hace nada. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer;
  n_esperada integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'usuarios' AND c.relrowsecurity) THEN
    RAISE EXCEPTION 'C5A ABORTADO: public.usuarios no tiene RLS activo; quitar la policy no bloquearía el INSERT. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_total
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin';
  SELECT count(*) INTO n_esperada
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[]
     AND with_check LIKE '%cliente%' AND with_check LIKE '%chofer%';

  IF n_total = 0 THEN
    RAISE NOTICE 'C5A: la policy ya no existe (¿ya aplicada?). No se hace nada.';
  ELSIF n_esperada = 1 THEN
    RAISE NOTICE 'C5A: estado previo confirmado. Se elimina la policy.';
  ELSE
    RAISE EXCEPTION 'C5A ABORTADO: anon_insert_usuarios_no_admin existe con una definición inesperada. No se modificó nada.';
  END IF;
END
$guarda$;

DROP POLICY IF EXISTS "anon_insert_usuarios_no_admin" ON public.usuarios;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND cmd IN ('INSERT', 'ALL')
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'C5A REVERTIDO: sigue habiendo % policy(s) de INSERT para anon en usuarios.', n;
  END IF;
  RAISE NOTICE 'C5A OK: anon ya no tiene ninguna policy de INSERT en usuarios.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ C5B · 20261009_quitar_insert_anon_evidencias_paradas.sql ═══════════════════
-- C5B · Fase 0 de seguridad (contención) — Retira las policies de INSERT anónimo en viaje_evidencias y paradas_viaje.
--
-- Problema:
--   · "viaje_evidencias_insert" (to public, with check true): cualquiera con la clave pública puede cargar evidencias
--     falsas en cualquier viaje.
--   · "permitir insertar paradas anon y authenticated" (with check true): cualquiera puede agregar paradas a cualquier viaje.
--
-- Por qué no rompe nada: las evidencias entran por /api/cargas/evidencia y las paradas se crean al publicar
-- (/api/cargas/publicar → app/lib/publicarCargaServidor.ts); ambas usan service_role. Ningún componente del navegador
-- inserta en estas tablas (inventario: scripts/staging/smoke/consultas-anon-frontend.mjs).
--
-- NO cambia: el SELECT anónimo de ambas tablas ni el UPDATE anónimo de paradas_viaje (lo usa viaje-activo al
-- completar una parada). Esos se cierran en la etapa 13 del plan, después de llevar esas operaciones a la API.
-- La subida de FOTOS de evidencias va a Storage (otra policy, no se toca acá).
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Rollback: supabase/rollbacks/20261009_quitar_insert_anon_evidencias_paradas.rollback.sql
-- Idempotente: una policy que ya no existe se saltea. Si alguna existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_ev_total integer; n_ev_ok integer;
  n_pa_total integer; n_pa_ok integer;
BEGIN
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('viaje_evidencias', 'paradas_viaje') AND c.relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'C5B ABORTADO: viaje_evidencias y paradas_viaje deben tener RLS activo. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_ev_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert';
  SELECT count(*) INTO n_ev_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND with_check = 'true';

  SELECT count(*) INTO n_pa_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated';
  SELECT count(*) INTO n_pa_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND with_check = 'true';

  IF n_ev_total > 0 AND n_ev_ok <> 1 THEN
    RAISE EXCEPTION 'C5B ABORTADO: viaje_evidencias_insert existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_pa_total > 0 AND n_pa_ok <> 1 THEN
    RAISE EXCEPTION 'C5B ABORTADO: "permitir insertar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'C5B: viaje_evidencias_insert %; permitir insertar paradas %.',
    CASE WHEN n_ev_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_pa_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public.viaje_evidencias;
DROP POLICY IF EXISTS "permitir insertar paradas anon y authenticated" ON public.paradas_viaje;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('viaje_evidencias', 'paradas_viaje') AND cmd IN ('INSERT', 'ALL')
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: sigue habiendo % policy(s) de INSERT para anon en viaje_evidencias/paradas_viaje.', n;
  END IF;
  -- Lo que NO debía cambiar sigue igual:
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje'
     AND policyname IN ('permitir leer paradas anon y authenticated', 'permitir actualizar paradas anon y authenticated');
  IF n <> 2 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: faltan las policies de SELECT/UPDATE de paradas_viaje (no debían tocarse).';
  END IF;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select';
  IF n <> 1 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: falta la policy viaje_evidencias_select (no debía tocarse).';
  END IF;
  RAISE NOTICE 'C5B OK: sin INSERT anónimo en viaje_evidencias ni paradas_viaje; SELECT/UPDATE intactos.';
END
$verificacion$;

COMMIT;

-- FIN DEL LOTE PRODUCCION 2: si llegaste acá sin errores, se aplicaron 4 migraciones.
SELECT 'LOTE PRODUCCION 2 OK: C3 C4 C5A C5B aplicadas' AS resultado;
