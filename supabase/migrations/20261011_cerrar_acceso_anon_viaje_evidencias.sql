-- S4 · Pre-fase 5 de seguridad — Cierra el acceso PÚBLICO a los datos de evidencias (no solo a sus fotos, que cierra S3).
--
-- Problema: "viaje_evidencias_select" (FOR SELECT TO public USING (true)) y el GRANT ALL a anon/authenticated dejan que
-- cualquiera con la clave pública lea TODAS las evidencias: nombres de quien entregó y recibió, observaciones, coordenadas,
-- eventos de cada viaje y referencias de fotos. "viaje_evidencias_insert" (C5B) deja además crear evidencias falsas.
--
-- Por qué no rompe nada: el navegador ya no lee `viaje_evidencias` (el admin usa GET /api/admin/evidencias con sesión
-- firmada) y las evidencias se crean por POST /api/cargas/evidencia con service_role. No hay Realtime ni funciones de base
-- sobre esta tabla.
--
-- ORDEN: después de C5B de la fase 0 (C5B verifica que exista viaje_evidencias_select: si S4 va antes, C5B aborta sin tocar
-- nada) y con el código desplegado. STAGING primero.
-- Rollback: supabase/rollbacks/20261011_cerrar_acceso_anon_viaje_evidencias.rollback.sql
-- Idempotente. Si alguna policy existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_sel_total integer; n_sel_ok integer; n_ins_total integer; n_ins_ok integer;
BEGIN
  IF to_regclass('public.viaje_evidencias') IS NULL THEN
    RAISE EXCEPTION 'S4 ABORTADO: no existe public.viaje_evidencias. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.viaje_evidencias'::regclass) THEN
    RAISE EXCEPTION 'S4 ABORTADO: public.viaje_evidencias debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_sel_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select';
  SELECT count(*) INTO n_sel_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND qual = 'true';
  SELECT count(*) INTO n_ins_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert';
  SELECT count(*) INTO n_ins_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND with_check = 'true';
  IF n_sel_total > 0 AND n_sel_ok <> 1 THEN
    RAISE EXCEPTION 'S4 ABORTADO: viaje_evidencias_select existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_ins_total > 0 AND n_ins_ok <> 1 THEN
    RAISE EXCEPTION 'S4 ABORTADO: viaje_evidencias_insert existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S4: viaje_evidencias_select %; viaje_evidencias_insert %.',
    CASE WHEN n_sel_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_ins_total = 0 THEN 'ya no existía (C5B aplicada)' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "viaje_evidencias_select" ON public.viaje_evidencias;
DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public.viaje_evidencias;
REVOKE ALL ON TABLE public.viaje_evidencias FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.viaje_evidencias_id_seq FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S4 REVERTIDO: sigue habiendo % policy(s) de viaje_evidencias para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.viaje_evidencias', 'SELECT') OR has_table_privilege('anon', 'public.viaje_evidencias', 'INSERT')
     OR has_table_privilege('authenticated', 'public.viaje_evidencias', 'SELECT') THEN
    RAISE EXCEPTION 'S4 REVERTIDO: la clave pública conserva privilegios sobre public.viaje_evidencias.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.viaje_evidencias', 'INSERT') THEN
    RAISE EXCEPTION 'S4 REVERTIDO: service_role perdió INSERT sobre public.viaje_evidencias (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S4 OK: la clave pública ya no lee ni crea evidencias; service_role intacto.';
END
$verificacion$;

COMMIT;
