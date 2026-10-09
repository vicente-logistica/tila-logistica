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
