-- S2 · Pre-fase 5 de seguridad — Cierra la lectura anónima de public.documentacion_chofer.
--
-- Problema: la policy "documentacion_chofer_select_anon" (FOR SELECT TO anon USING (true)) y el GRANT ALL a anon/authenticated
-- dejan que cualquiera con la clave pública lea la documentación de TODOS los choferes: referencias a DNI, licencia,
-- antecedentes, seguro, cédula verde, VTV, fotos del vehículo y el código de antecedentes penales.
--
-- Por qué no rompe nada (con el código de docs/seguridad/05-CIERRE-VEHICULOS-DOCUMENTACION.md ya desplegado): el navegador
-- ya no lee `documentacion_chofer`; lo hacen GET /api/chofer/documentacion (el chofer) y
-- GET /api/admin/choferes/[id]/documentacion (admin) con service_role y sesión firmada. Las escrituras ya eran por API.
--
-- ORDEN: 1) código desplegado y verificado; 2) STAGING + regresión; 3) producción. NO aplicar antes del código: los paneles
-- de versiones anteriores leen con la anon y dejarían de ver la documentación (y no dejarían ponerse en línea a choferes).
-- Rollback: supabase/rollbacks/20261010_cerrar_lectura_anon_documentacion_chofer.rollback.sql
-- Idempotente: si la policy ya no existe se saltea. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer; n_ok integer;
BEGIN
  IF to_regclass('public.documentacion_chofer') IS NULL THEN
    RAISE EXCEPTION 'S2 ABORTADO: no existe public.documentacion_chofer. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.documentacion_chofer'::regclass) THEN
    RAISE EXCEPTION 'S2 ABORTADO: public.documentacion_chofer debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer' AND policyname = 'documentacion_chofer_select_anon';
  SELECT count(*) INTO n_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer' AND policyname = 'documentacion_chofer_select_anon'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[] AND qual = 'true';
  IF n_total > 0 AND n_ok <> 1 THEN
    RAISE EXCEPTION 'S2 ABORTADO: documentacion_chofer_select_anon existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S2: documentacion_chofer_select_anon %.', CASE WHEN n_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "documentacion_chofer_select_anon" ON public.documentacion_chofer;
-- Defensa en profundidad: sin privilegios de tabla para los roles de la clave pública (hoy tienen ALL; RLS negaba escrituras).
REVOKE ALL ON TABLE public.documentacion_chofer FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S2 REVERTIDO: sigue habiendo % policy(s) de documentacion_chofer para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.documentacion_chofer', 'SELECT') OR has_table_privilege('authenticated', 'public.documentacion_chofer', 'SELECT') THEN
    RAISE EXCEPTION 'S2 REVERTIDO: anon o authenticated conservan SELECT sobre public.documentacion_chofer.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.documentacion_chofer', 'SELECT') THEN
    RAISE EXCEPTION 'S2 REVERTIDO: service_role perdió SELECT sobre public.documentacion_chofer (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S2 OK: la clave pública ya no lee public.documentacion_chofer; service_role intacto.';
END
$verificacion$;

COMMIT;
