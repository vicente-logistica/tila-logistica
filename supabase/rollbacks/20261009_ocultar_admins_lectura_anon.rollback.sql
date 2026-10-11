-- ROLLBACK de C3 — supabase/migrations/20261009_ocultar_admins_lectura_anon.sql
-- Vuelve anon_select_usuarios a su condición original `true`: la anon vuelve a ver las filas de administradores.
-- Usarlo solo si, tras aplicar C3, alguna pantalla que lee usuarios con la anon dejó de funcionar.
--
-- Idempotente. Si la policy no existe, ABORTA (no la crea a ciegas: revisar con VERIFICAR-ESTADO-POSTERIOR.sql).
-- Guarda (para no AMPLIAR permisos por error): solo actúa si la condición actual es EXACTAMENTE la que deja C3.
-- Si ya es `true`, no hace nada. Cualquier otra condición (p. ej. una etapa posterior que la endureció) → ABORTA.
-- Procedimiento y verificación: docs/seguridad/03-FASE0-CONTENCION.md (sección Rollback).

BEGIN;

DO $guarda$
DECLARE
  condicion text;
BEGIN
  SELECT qual INTO condicion FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios'
     AND cmd = 'SELECT' AND roles = ARRAY['anon']::name[];
  IF condicion IS NULL THEN
    RAISE EXCEPTION 'Rollback C3 ABORTADO: no existe anon_select_usuarios (SELECT, anon). No se modificó nada.';
  ELSIF condicion = 'true' THEN
    RAISE NOTICE 'Rollback C3: la condición ya es true (estado previo a C3). No hay nada que revertir.';
  ELSIF condicion = '(COALESCE(rol, ''''::text) <> ''admin''::text)' THEN
    RAISE NOTICE 'Rollback C3: estado posterior a C3 confirmado. Se vuelve a using (true).';
  ELSE
    RAISE EXCEPTION 'Rollback C3 ABORTADO: la condición actual (%) no es la que deja C3; revertir ampliaría permisos. No se modificó nada.', condicion;
  END IF;
END
$guarda$;

ALTER POLICY "anon_select_usuarios" ON public.usuarios
  USING (true);

DO $verificacion$
DECLARE
  condicion text;
BEGIN
  SELECT qual INTO condicion FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios';
  IF condicion IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Rollback C3 REVERTIDO: la condición quedó en % (se esperaba true).', condicion;
  END IF;
  RAISE NOTICE 'Rollback C3 OK: anon_select_usuarios vuelve a using (true).';
END
$verificacion$;

COMMIT;
