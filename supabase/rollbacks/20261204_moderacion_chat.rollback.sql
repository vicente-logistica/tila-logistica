-- ROLLBACK de M1 — supabase/migrations/20261204_moderacion_chat.sql
-- Se niega si ya hay denuncias (son registros de moderación que no se pierden en silencio). Los bloqueos se descartan.
BEGIN;

DO $guarda$
BEGIN
  IF to_regclass('public.reportes_contenido') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.reportes_contenido) THEN
    RAISE EXCEPTION 'Rollback M1 ABORTADO: reportes_contenido tiene denuncias. Exportarlas y decidir antes de borrar.';
  END IF;
END
$guarda$;

DROP TABLE IF EXISTS public.bloqueos_usuarios;
DROP TABLE IF EXISTS public.reportes_contenido;

COMMIT;
