-- ROLLBACK de S2 — supabase/migrations/20261010_cerrar_lectura_anon_documentacion_chofer.sql
-- Recrea "documentacion_chofer_select_anon" con su texto EXACTO de producción (foto del 2026-09-19, docs/staging/sql/05-rls-policies.sql)
-- y devuelve a anon SOLO el SELECT (antes tenía ALL, pero RLS ya negaba las escrituras: no se amplía nada que se usara).
-- Usarlo solo si, tras aplicar S2, algún panel dejó de ver la documentación de choferes (no debería: leen por la API).
-- Idempotente: la policy se crea solo si no existe.

BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentacion_chofer' AND policyname = 'documentacion_chofer_select_anon') THEN
    RAISE NOTICE 'Rollback S2: documentacion_chofer_select_anon ya existe; no se recrea.';
  ELSE
    CREATE POLICY "documentacion_chofer_select_anon" ON public.documentacion_chofer
      AS PERMISSIVE
      FOR SELECT
      TO anon
      USING (true);
    RAISE NOTICE 'Rollback S2: documentacion_chofer_select_anon recreada.';
  END IF;
END
$rollback$;

GRANT SELECT ON TABLE public.documentacion_chofer TO anon;

DO $verificacion$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'documentacion_chofer'
                  AND policyname = 'documentacion_chofer_select_anon' AND cmd = 'SELECT' AND roles = ARRAY['anon']::name[] AND qual = 'true')
     OR NOT has_table_privilege('anon', 'public.documentacion_chofer', 'SELECT') THEN
    RAISE EXCEPTION 'Rollback S2 REVERTIDO: no quedó la lectura anónima tal como estaba.';
  END IF;
  RAISE NOTICE 'Rollback S2 OK.';
END
$verificacion$;

COMMIT;
