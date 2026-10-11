-- S6 · Pre-fase 5 de seguridad — Cierra el acceso PÚBLICO a `paradas_viaje` (lectura y modificación).
--
-- Problema: "permitir leer paradas anon y authenticated" (FOR SELECT USING (true)) y "permitir actualizar paradas anon y
-- authenticated" (FOR UPDATE USING (true) WITH CHECK (true)), más el GRANT ALL a anon/authenticated, dejan que cualquiera
-- con la clave pública lea las direcciones de retiro y entrega (con coordenadas) de TODOS los viajes y marque o cambie
-- paradas de cualquier viaje. "permitir insertar paradas …" la retira C5B (fase 0); si siguiera, se retira acá.
--
-- Por qué no rompe nada: el navegador ya no toca `paradas_viaje`. Lee por GET /api/cargas/paradas (solo cargas que el
-- usuario puede ver) y completa paradas por POST /api/cargas/paradas/completar (solo el chofer asignado, viaje en curso);
-- ambas con service_role. Las paradas se crean al publicar (service_role). La tabla NO está en la publicación de Realtime
-- (docs/staging/sql/07-realtime.sql) y no hay funciones ni triggers sobre ella.
--
-- ORDEN: con el código desplegado y DESPUÉS de C5B de la fase 0 (C5B verifica que existan las policies de SELECT/UPDATE de
-- paradas: si S6 va antes, C5B aborta sin tocar nada, y alcanza con S6). STAGING primero.
-- Rollback: supabase/rollbacks/20261012_cerrar_acceso_anon_paradas_viaje.rollback.sql
-- Idempotente. Si alguna policy existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_sel_total integer; n_sel_ok integer; n_upd_total integer; n_upd_ok integer; n_ins_total integer; n_ins_ok integer;
BEGIN
  IF to_regclass('public.paradas_viaje') IS NULL THEN
    RAISE EXCEPTION 'S6 ABORTADO: no existe public.paradas_viaje. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.paradas_viaje'::regclass) THEN
    RAISE EXCEPTION 'S6 ABORTADO: public.paradas_viaje debe tener RLS activo. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_sel_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir leer paradas anon y authenticated';
  SELECT count(*) INTO n_sel_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir leer paradas anon y authenticated'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND qual = 'true';

  SELECT count(*) INTO n_upd_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir actualizar paradas anon y authenticated';
  SELECT count(*) INTO n_upd_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir actualizar paradas anon y authenticated'
     AND cmd = 'UPDATE' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND qual = 'true' AND with_check = 'true';

  SELECT count(*) INTO n_ins_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated';
  SELECT count(*) INTO n_ins_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND with_check = 'true';

  IF n_sel_total > 0 AND n_sel_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir leer paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_upd_total > 0 AND n_upd_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir actualizar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_ins_total > 0 AND n_ins_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir insertar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S6: lectura %; actualización %; alta %.',
    CASE WHEN n_sel_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_upd_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_ins_total = 0 THEN 'ya no existía (C5B aplicada)' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "permitir leer paradas anon y authenticated" ON public.paradas_viaje;
DROP POLICY IF EXISTS "permitir actualizar paradas anon y authenticated" ON public.paradas_viaje;
DROP POLICY IF EXISTS "permitir insertar paradas anon y authenticated" ON public.paradas_viaje;
REVOKE ALL ON TABLE public.paradas_viaje FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.paradas_viaje_id_seq FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S6 REVERTIDO: sigue habiendo % policy(s) de paradas_viaje para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.paradas_viaje', 'SELECT') OR has_table_privilege('anon', 'public.paradas_viaje', 'UPDATE')
     OR has_table_privilege('anon', 'public.paradas_viaje', 'INSERT') OR has_table_privilege('authenticated', 'public.paradas_viaje', 'SELECT') THEN
    RAISE EXCEPTION 'S6 REVERTIDO: la clave pública conserva privilegios sobre public.paradas_viaje.';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.paradas_viaje', 'SELECT')
          AND has_table_privilege('service_role', 'public.paradas_viaje', 'INSERT')
          AND has_table_privilege('service_role', 'public.paradas_viaje', 'UPDATE')) THEN
    RAISE EXCEPTION 'S6 REVERTIDO: service_role perdió privilegios sobre public.paradas_viaje (no debían tocarse).';
  END IF;
  RAISE NOTICE 'S6 OK: la clave pública ya no lee, crea ni modifica paradas; service_role intacto.';
END
$verificacion$;

COMMIT;
