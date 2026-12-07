-- ROLLBACK de E2 — supabase/migrations/20261203_eliminacion_cuentas_funciones.sql
--
-- Quita los triggers de cargas y las funciones. No toca datos.
-- ATENCIÓN: un rollback ESTRUCTURAL no recupera datos. Las cuentas ya anonimizadas (usuarios.anonimizado_at no nulo)
-- siguen anonimizadas; los archivos borrados de Storage no vuelven.
-- Efecto: las solicitudes confirmadas dejan de impedir operaciones nuevas (la app vuelve al comportamiento de hoy).
-- Ejecutar ANTES del rollback de E1.

BEGIN;

DROP TRIGGER IF EXISTS trg_baja_impide_publicar ON public.cargas;
DROP TRIGGER IF EXISTS trg_baja_impide_asignar  ON public.cargas;
DROP FUNCTION IF EXISTS public.impedir_operacion_nueva_con_baja();
DROP FUNCTION IF EXISTS public.ejecutar_eliminacion_cuenta(bigint, uuid);
DROP FUNCTION IF EXISTS public.purgar_retenciones_vencidas(date);
DROP FUNCTION IF EXISTS public.eliminacion_evaluar_bloqueos(uuid, bigint);

DO $verificacion$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('trg_baja_impide_publicar', 'trg_baja_impide_asignar')) THEN
    RAISE EXCEPTION 'Rollback E2 ABORTADO: quedaron triggers.';
  END IF;
  RAISE NOTICE 'Rollback E2 OK: triggers y funciones de eliminación quitados (los datos no cambian).';
END
$verificacion$;

COMMIT;
