-- ROLLBACK de E1 — supabase/migrations/20261203_eliminacion_cuentas_modelo.sql
--
-- Se NIEGA (y no modifica nada) si:
--   · hay alguna solicitud registrada (perdería el registro del cumplimiento del art. 16 de la Ley 25.326), o
--   · hay retenciones (perdería los datos conservados por obligación legal), o
--   · hay alguna cuenta anonimizada (la columna usuarios.anonimizado_at es la única marca de la anonimización).
-- En esos casos: exportar las tablas con autorización y decidir; nunca forzar.
-- ATENCIÓN: un rollback ESTRUCTURAL no recupera datos anonimizados ni archivos borrados.
-- Requiere haber aplicado antes el rollback de E2 (funciones y triggers).

BEGIN;

DO $rollback$
DECLARE
  n bigint;
BEGIN
  IF to_regproc('public.ejecutar_eliminacion_cuenta') IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback E1 ABORTADO: primero aplicar el rollback de E2 (20261203_eliminacion_cuentas_funciones.rollback.sql).';
  END IF;
  IF to_regclass('public.solicitudes_eliminacion_cuenta') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.solicitudes_eliminacion_cuenta' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'Rollback E1 ABORTADO: hay % solicitud(es) de eliminación registradas. No se modificó nada.', n;
    END IF;
  END IF;
  IF to_regclass('public.retenciones_baja') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.retenciones_baja' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'Rollback E1 ABORTADO: hay % retención(es) registradas. No se modificó nada.', n;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'usuarios' AND column_name = 'anonimizado_at') THEN
    EXECUTE 'SELECT count(*) FROM public.usuarios WHERE anonimizado_at IS NOT NULL' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'Rollback E1 ABORTADO: hay % cuenta(s) anonimizadas. No se modificó nada.', n;
    END IF;
  END IF;

  DROP TABLE IF EXISTS public.retenciones_baja;
  DROP TABLE IF EXISTS public.solicitudes_eliminacion_cuenta;
  DROP TABLE IF EXISTS public.intentos_eliminacion_web;
  DROP TABLE IF EXISTS public.politica_retencion_datos;
  DROP TABLE IF EXISTS public.configuracion_eliminacion;
  ALTER TABLE public.usuarios DROP COLUMN IF EXISTS anonimizado_at;
  RAISE NOTICE 'Rollback E1 OK: modelo de eliminación quitado (estaba vacío).';
END
$rollback$;

COMMIT;
