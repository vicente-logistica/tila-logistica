-- ROLLBACK de C5B — supabase/migrations/20261009_quitar_insert_anon_evidencias_paradas.sql
-- Recrea las dos policies de INSERT anónimo con su texto EXACTO de producción (foto del 2026-09-19,
-- docs/staging/sql/05-rls-policies.sql). Vuelve a permitir insertar evidencias y paradas con la clave pública.
-- Usarlo solo si, tras aplicar C5B, la carga de evidencias o la publicación de cargas dejaron de funcionar
-- (no debería: ambas usan service_role).
--
-- Idempotente: cada policy se crea solo si no existe.
-- Procedimiento y verificación: docs/seguridad/03-FASE0-CONTENCION.md (sección Rollback).

BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert') THEN
    RAISE NOTICE 'Rollback C5B: viaje_evidencias_insert ya existe; no se recrea.';
  ELSE
    CREATE POLICY "viaje_evidencias_insert" ON public.viaje_evidencias
      AS PERMISSIVE
      FOR INSERT
      TO public
      WITH CHECK (true);
    RAISE NOTICE 'Rollback C5B: viaje_evidencias_insert recreada.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated') THEN
    RAISE NOTICE 'Rollback C5B: "permitir insertar paradas anon y authenticated" ya existe; no se recrea.';
  ELSE
    CREATE POLICY "permitir insertar paradas anon y authenticated" ON public.paradas_viaje
      AS PERMISSIVE
      FOR INSERT
      TO anon, authenticated
      WITH CHECK (true);
    RAISE NOTICE 'Rollback C5B: "permitir insertar paradas anon y authenticated" recreada.';
  END IF;
END
$rollback$;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND cmd = 'INSERT'
     AND ((tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert')
       OR (tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated'));
  IF n <> 2 THEN
    RAISE EXCEPTION 'Rollback C5B REVERTIDO: se esperaban 2 policies de INSERT y hay %.', n;
  END IF;
  RAISE NOTICE 'Rollback C5B OK.';
END
$verificacion$;

COMMIT;
