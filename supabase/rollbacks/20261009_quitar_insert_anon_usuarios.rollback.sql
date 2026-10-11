-- ROLLBACK de C5A — supabase/migrations/20261009_quitar_insert_anon_usuarios.sql
-- Recrea la policy de INSERT anónimo en public.usuarios con su texto EXACTO de producción (foto del 2026-09-19,
-- docs/staging/sql/05-rls-policies.sql). Vuelve a permitir crear usuarios cliente/chofer con la clave pública.
-- Usarlo solo si, tras aplicar C5A, el registro dejó de funcionar (no debería: usa service_role).
--
-- Idempotente: si la policy ya existe, no la duplica.
-- Procedimiento y verificación: docs/seguridad/03-FASE0-CONTENCION.md (sección Rollback).

BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin') THEN
    RAISE NOTICE 'Rollback C5A: la policy ya existe; no se recrea.';
  ELSE
    CREATE POLICY "anon_insert_usuarios_no_admin" ON public.usuarios
      AS PERMISSIVE
      FOR INSERT
      TO anon
      WITH CHECK ((rol = ANY (ARRAY['cliente'::text, 'chofer'::text])));
    RAISE NOTICE 'Rollback C5A: policy anon_insert_usuarios_no_admin recreada.';
  END IF;
END
$rollback$;

DO $verificacion$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies
                  WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin'
                    AND cmd = 'INSERT' AND roles = ARRAY['anon']::name[]) THEN
    RAISE EXCEPTION 'Rollback C5A REVERTIDO: la policy no quedó creada como se esperaba.';
  END IF;
  RAISE NOTICE 'Rollback C5A OK.';
END
$verificacion$;

COMMIT;
