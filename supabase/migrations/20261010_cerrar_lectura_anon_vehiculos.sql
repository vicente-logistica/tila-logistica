-- S1 · Pre-fase 5 de seguridad — Cierra la lectura anónima de public.vehiculos.
--
-- Problema: la policy "vehiculos_select_anon" (FOR SELECT TO anon USING (true)) y el GRANT ALL a anon/authenticated dejan
-- que cualquiera con la clave pública lea TODOS los vehículos (patentes, dueños, referencias a cédula verde, seguro y VTV) y,
-- con el módulo de empresas, la flota de cada empresa (empresa_id, disponibilidad). BLOQUEANTE de la fase 5.
--
-- Por qué no rompe nada (con el código de docs/seguridad/05-CIERRE-VEHICULOS-DOCUMENTACION.md ya desplegado): el navegador
-- ya no lee `vehiculos`; lo hacen GET /api/chofer/vehiculos y GET /api/cargas/vehiculos-cliente con service_role y sesión
-- firmada. Las escrituras ya eran por API (service_role). service_role no depende de policies ni de estos GRANT.
--
-- ORDEN: 1) código desplegado y verificado; 2) STAGING + regresión; 3) producción. NO aplicar antes del código: los paneles
-- de versiones anteriores leen con la anon y dejarían de ver vehículos.
-- Rollback: supabase/rollbacks/20261010_cerrar_lectura_anon_vehiculos.rollback.sql
-- Idempotente: si la policy ya no existe se saltea. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer; n_ok integer;
BEGIN
  IF to_regclass('public.vehiculos') IS NULL THEN
    RAISE EXCEPTION 'S1 ABORTADO: no existe public.vehiculos. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.vehiculos'::regclass) THEN
    RAISE EXCEPTION 'S1 ABORTADO: public.vehiculos debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos' AND policyname = 'vehiculos_select_anon';
  SELECT count(*) INTO n_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos' AND policyname = 'vehiculos_select_anon'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[] AND qual = 'true';
  IF n_total > 0 AND n_ok <> 1 THEN
    RAISE EXCEPTION 'S1 ABORTADO: vehiculos_select_anon existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S1: vehiculos_select_anon %.', CASE WHEN n_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "vehiculos_select_anon" ON public.vehiculos;
-- Defensa en profundidad: sin privilegios de tabla para los roles de la clave pública (hoy tienen ALL; RLS negaba escrituras).
REVOKE ALL ON TABLE public.vehiculos FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S1 REVERTIDO: sigue habiendo % policy(s) de vehiculos para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.vehiculos', 'SELECT') OR has_table_privilege('authenticated', 'public.vehiculos', 'SELECT') THEN
    RAISE EXCEPTION 'S1 REVERTIDO: anon o authenticated conservan SELECT sobre public.vehiculos.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.vehiculos', 'SELECT') THEN
    RAISE EXCEPTION 'S1 REVERTIDO: service_role perdió SELECT sobre public.vehiculos (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S1 OK: la clave pública ya no lee public.vehiculos; service_role intacto.';
END
$verificacion$;

COMMIT;
