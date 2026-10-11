-- ROLLBACK de S5 — supabase/migrations/20261011_auditoria_operaciones.sql
-- NO borra la tabla si tiene filas (perdería el registro de auditoría): en ese caso aborta y hay que exportarla antes.
-- Sin la tabla, el código sigue funcionando (deja la auditoría en los logs del servidor).

BEGIN;

DO $rollback$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('public.auditoria_operaciones') IS NULL THEN
    RAISE NOTICE 'Rollback S5: la tabla no existe; nada que hacer.';
    RETURN;
  END IF;
  EXECUTE 'SELECT count(*) FROM public.auditoria_operaciones' INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'Rollback S5 ABORTADO: auditoria_operaciones tiene % fila(s). Exportarlas antes de borrar. No se modificó nada.', n;
  END IF;
  DROP TABLE public.auditoria_operaciones;
  RAISE NOTICE 'Rollback S5 OK: tabla vacía eliminada.';
END
$rollback$;

COMMIT;
