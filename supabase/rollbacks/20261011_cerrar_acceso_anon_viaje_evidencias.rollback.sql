-- ROLLBACK de S4 — supabase/migrations/20261011_cerrar_acceso_anon_viaje_evidencias.sql
-- Recrea SOLO la lectura: "viaje_evidencias_select" con su texto EXACTO de producción (foto del 2026-09-19,
-- docs/staging/sql/05-rls-policies.sql) y GRANT SELECT a anon y authenticated (la policy es TO public).
-- NO recrea "viaje_evidencias_insert": cerrarla es C5B de la fase 0 (su propio rollback la recrea si hiciera falta).
-- Usarlo solo si, tras S4, alguna pantalla dejó de ver evidencias (no debería: el admin las lee por la API).
-- Idempotente.

BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select') THEN
    RAISE NOTICE 'Rollback S4: viaje_evidencias_select ya existe; no se recrea.';
  ELSE
    CREATE POLICY "viaje_evidencias_select" ON public.viaje_evidencias
      AS PERMISSIVE
      FOR SELECT
      TO public
      USING (true);
    RAISE NOTICE 'Rollback S4: viaje_evidencias_select recreada.';
  END IF;
END
$rollback$;

GRANT SELECT ON TABLE public.viaje_evidencias TO anon, authenticated;

DO $verificacion$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'viaje_evidencias'
                  AND policyname = 'viaje_evidencias_select' AND cmd = 'SELECT' AND roles = ARRAY['public']::name[] AND qual = 'true')
     OR NOT has_table_privilege('anon', 'public.viaje_evidencias', 'SELECT') THEN
    RAISE EXCEPTION 'Rollback S4 REVERTIDO: no quedó la lectura pública tal como estaba.';
  END IF;
  RAISE NOTICE 'Rollback S4 OK.';
END
$verificacion$;

COMMIT;
