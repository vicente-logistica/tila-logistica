-- ROLLBACK de S6 — supabase/migrations/20261012_cerrar_acceso_anon_paradas_viaje.sql
-- Recrea la LECTURA y la ACTUALIZACIÓN anónimas de paradas_viaje con su texto EXACTO de producción (foto del 2026-09-19,
-- docs/staging/sql/05-rls-policies.sql) y GRANT SELECT, UPDATE a anon y authenticated (las policies son TO anon, authenticated).
-- NO recrea "permitir insertar paradas anon y authenticated": cerrarla es C5B de la fase 0 (su rollback la recrea).
-- Usarlo solo si, tras S6, una versión vieja del navegador que todavía lee/completa paradas con la clave anon no puede
-- actualizarse (el código actual usa /api/cargas/paradas). Reabre el problema que cierra S6.
-- Idempotente.

BEGIN;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir leer paradas anon y authenticated') THEN
    RAISE NOTICE 'Rollback S6: la policy de lectura ya existe; no se recrea.';
  ELSE
    CREATE POLICY "permitir leer paradas anon y authenticated" ON public.paradas_viaje
      AS PERMISSIVE
      FOR SELECT
      TO anon, authenticated
      USING (true);
    RAISE NOTICE 'Rollback S6: policy de lectura recreada.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir actualizar paradas anon y authenticated') THEN
    RAISE NOTICE 'Rollback S6: la policy de actualización ya existe; no se recrea.';
  ELSE
    CREATE POLICY "permitir actualizar paradas anon y authenticated" ON public.paradas_viaje
      AS PERMISSIVE
      FOR UPDATE
      TO anon, authenticated
      USING (true)
      WITH CHECK (true);
    RAISE NOTICE 'Rollback S6: policy de actualización recreada.';
  END IF;
END
$rollback$;

GRANT SELECT, UPDATE ON TABLE public.paradas_viaje TO anon, authenticated;

DO $verificacion$
BEGIN
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'paradas_viaje'
        AND policyname IN ('permitir leer paradas anon y authenticated', 'permitir actualizar paradas anon y authenticated')) <> 2
     OR NOT has_table_privilege('anon', 'public.paradas_viaje', 'SELECT')
     OR NOT has_table_privilege('anon', 'public.paradas_viaje', 'UPDATE') THEN
    RAISE EXCEPTION 'Rollback S6 REVERTIDO: no quedaron la lectura y la actualización tal como estaban.';
  END IF;
  RAISE NOTICE 'Rollback S6 OK.';
END
$verificacion$;

COMMIT;
