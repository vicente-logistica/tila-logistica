-- C5B · Fase 0 de seguridad (contención) — Retira las policies de INSERT anónimo en viaje_evidencias y paradas_viaje.
--
-- Problema:
--   · "viaje_evidencias_insert" (to public, with check true): cualquiera con la clave pública puede cargar evidencias
--     falsas en cualquier viaje.
--   · "permitir insertar paradas anon y authenticated" (with check true): cualquiera puede agregar paradas a cualquier viaje.
--
-- Por qué no rompe nada: las evidencias entran por /api/cargas/evidencia y las paradas se crean al publicar
-- (/api/cargas/publicar → app/lib/publicarCargaServidor.ts); ambas usan service_role. Ningún componente del navegador
-- inserta en estas tablas (inventario: scripts/staging/smoke/consultas-anon-frontend.mjs).
--
-- NO cambia: el SELECT anónimo de ambas tablas ni el UPDATE anónimo de paradas_viaje (lo usa viaje-activo al
-- completar una parada). Esos se cierran en la etapa 13 del plan, después de llevar esas operaciones a la API.
-- La subida de FOTOS de evidencias va a Storage (otra policy, no se toca acá).
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Rollback: supabase/rollbacks/20261009_quitar_insert_anon_evidencias_paradas.rollback.sql
-- Idempotente: una policy que ya no existe se saltea. Si alguna existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_ev_total integer; n_ev_ok integer;
  n_pa_total integer; n_pa_ok integer;
BEGIN
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('viaje_evidencias', 'paradas_viaje') AND c.relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'C5B ABORTADO: viaje_evidencias y paradas_viaje deben tener RLS activo. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_ev_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert';
  SELECT count(*) INTO n_ev_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND with_check = 'true';

  SELECT count(*) INTO n_pa_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated';
  SELECT count(*) INTO n_pa_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND with_check = 'true';

  IF n_ev_total > 0 AND n_ev_ok <> 1 THEN
    RAISE EXCEPTION 'C5B ABORTADO: viaje_evidencias_insert existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_pa_total > 0 AND n_pa_ok <> 1 THEN
    RAISE EXCEPTION 'C5B ABORTADO: "permitir insertar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'C5B: viaje_evidencias_insert %; permitir insertar paradas %.',
    CASE WHEN n_ev_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_pa_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public.viaje_evidencias;
DROP POLICY IF EXISTS "permitir insertar paradas anon y authenticated" ON public.paradas_viaje;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('viaje_evidencias', 'paradas_viaje') AND cmd IN ('INSERT', 'ALL')
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: sigue habiendo % policy(s) de INSERT para anon en viaje_evidencias/paradas_viaje.', n;
  END IF;
  -- Lo que NO debía cambiar sigue igual:
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje'
     AND policyname IN ('permitir leer paradas anon y authenticated', 'permitir actualizar paradas anon y authenticated');
  IF n <> 2 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: faltan las policies de SELECT/UPDATE de paradas_viaje (no debían tocarse).';
  END IF;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select';
  IF n <> 1 THEN
    RAISE EXCEPTION 'C5B REVERTIDO: falta la policy viaje_evidencias_select (no debía tocarse).';
  END IF;
  RAISE NOTICE 'C5B OK: sin INSERT anónimo en viaje_evidencias ni paradas_viaje; SELECT/UPDATE intactos.';
END
$verificacion$;

COMMIT;
