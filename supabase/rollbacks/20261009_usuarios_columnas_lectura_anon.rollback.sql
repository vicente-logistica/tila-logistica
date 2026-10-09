-- ROLLBACK de C4 — supabase/migrations/20261009_usuarios_columnas_lectura_anon.sql
-- ⚠ Vuelve a exponer a la anon TODAS las columnas de public.usuarios (password, email, dni, CBU…).
-- Usarlo solo si, tras aplicar C4, alguna pantalla dejó de funcionar con "permission denied for table usuarios".
--
-- Restaura EXACTAMENTE el estado previo en lo que respecta a SELECT: SELECT de TABLA para anon y authenticated
-- (como dejaba `grant all`, sin grant option) y retira los GRANT por columna que agregó C4. No otorga nada más.
--
-- Guarda (para no AMPLIAR permisos por error): solo actúa si la base está en el estado que deja C4
-- (sin SELECT de tabla y con las columnas de C4). Si ya está revertida, no hace nada. Cualquier otro estado
-- (p. ej. una etapa posterior que endureció más la tabla) → ABORTA sin tocar nada.
-- Procedimiento y verificación: docs/seguridad/03-FASE0-CONTENCION.md (sección Rollback).

BEGIN;

DO $guarda$
DECLARE
  tabla_anon boolean := has_table_privilege('anon', 'public.usuarios', 'SELECT');
  tabla_auth boolean := has_table_privilege('authenticated', 'public.usuarios', 'SELECT');
  col_anon boolean := has_column_privilege('anon', 'public.usuarios', 'id', 'SELECT');
BEGIN
  IF tabla_anon AND tabla_auth THEN
    RAISE NOTICE 'Rollback C4: anon y authenticated ya tienen SELECT de tabla (estado previo a C4). No hay nada que revertir.';
  ELSIF NOT tabla_anon AND NOT tabla_auth AND col_anon THEN
    RAISE NOTICE 'Rollback C4: estado posterior a C4 confirmado. Se restaura el SELECT de tabla.';
  ELSE
    RAISE EXCEPTION 'Rollback C4 ABORTADO: la base no está en el estado que deja C4 (tabla anon=%, tabla authenticated=%, columna id anon=%). Revisar con VERIFICAR-ESTADO-POSTERIOR.sql. No se modificó nada.',
      tabla_anon, tabla_auth, col_anon;
  END IF;
END
$guarda$;

GRANT SELECT ON TABLE public.usuarios TO anon, authenticated;

-- Quitar los grants por columna de C4 NO quita el SELECT de tabla recién restaurado (son privilegios distintos).
REVOKE SELECT (id, nombre, telefono, vehiculo, tipo_vehiculo, vehiculo_activo_id,
               bateria_nivel, bateria_cargando, ultima_senal_at, online, navegador_preferido, categoria_legal)
  ON TABLE public.usuarios FROM anon, authenticated;

DO $verificacion$
BEGIN
  IF NOT has_table_privilege('anon', 'public.usuarios', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.usuarios', 'SELECT') THEN
    RAISE EXCEPTION 'Rollback C4 REVERTIDO: anon/authenticated no recuperaron el SELECT de tabla.';
  END IF;
  IF has_table_privilege('anon', 'public.usuarios', 'SELECT WITH GRANT OPTION') THEN
    RAISE EXCEPTION 'Rollback C4 REVERTIDO: anon quedó con GRANT OPTION (más que el estado previo).';
  END IF;
  RAISE NOTICE 'Rollback C4 OK: SELECT de tabla restaurado para anon y authenticated (estado previo a C4).';
END
$verificacion$;

COMMIT;
