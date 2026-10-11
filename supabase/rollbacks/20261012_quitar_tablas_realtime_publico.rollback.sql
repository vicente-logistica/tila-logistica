-- ROLLBACK de S7 — supabase/migrations/20261012_quitar_tablas_realtime_publico.sql
-- Vuelve a publicar cargas y mensajes_viaje en supabase_realtime (estado de la foto de producción del 2026-09-19).
-- No toca policies ni privilegios (las dos tablas siguen con RLS y sin policies).
-- Idempotente.

BEGIN;

DO $rollback$
DECLARE t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'Rollback S7 ABORTADO: no existe la publicación supabase_realtime. No se modificó nada.';
  END IF;
  FOREACH t IN ARRAY ARRAY['cargas', 'mensajes_viaje'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
      RAISE NOTICE 'Rollback S7: % vuelve a supabase_realtime.', t;
    END IF;
  END LOOP;
END
$rollback$;

DO $verificacion$
BEGIN
  IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
        AND tablename IN ('cargas', 'mensajes_viaje')) <> 2 THEN
    RAISE EXCEPTION 'Rollback S7 REVERTIDO: no quedaron publicadas cargas y mensajes_viaje.';
  END IF;
  RAISE NOTICE 'Rollback S7 OK.';
END
$verificacion$;

COMMIT;
