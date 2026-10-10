-- ROLLBACK de la FASE 1 — supabase/migrations/20261009_modulo_empresas_modelo.sql
-- Deja el esquema EXACTAMENTE como antes de la fase 1 (vehiculos.chofer_id vuelve a NOT NULL; sin columnas, índices,
-- tablas ni funciones nuevas). No toca ninguna fila de usuarios, vehiculos ni cargas.
--
-- Guarda (para no PERDER DATOS): solo se ejecuta si el módulo todavía no se usó, es decir, si las tablas nuevas están
-- vacías, ninguna carga tiene datos de empresa y no hay vehículos de empresa. Si hay datos, ABORTA sin tocar nada: en ese
-- caso, en lugar de este rollback se apaga el módulo con TILA_MODULO_EMPRESAS=off (los datos quedan inertes).
--
-- El bucket privado `documentacion-empresas` NO se borra por SQL (Supabase bloquea el borrado directo en storage):
-- vacío y privado no expone nada; si se quiere quitar, desde el panel de Storage.
-- Idempotente. Procedimiento: docs/empresas/FASE1-MODELO.md §6.

BEGIN;

DO $guarda$
DECLARE
  t text;
  hay boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['empresas', 'empresa_miembros', 'empresa_invitaciones', 'empresa_depositos', 'documentacion_empresa',
                           'flota_habilitaciones', 'chofer_contexto', 'viaje_asignaciones', 'billetera_empresa'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', t) INTO hay;
      IF hay THEN
        RAISE EXCEPTION 'Rollback FASE1 ABORTADO: la tabla % tiene datos. Apagar el módulo (TILA_MODULO_EMPRESAS=off) en lugar de revertir.', t;
      END IF;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.cargas'::regclass AND attname = 'empresa_cliente_id' AND NOT attisdropped) THEN
    IF EXISTS (SELECT 1 FROM public.cargas
                WHERE empresa_cliente_id IS NOT NULL OR empresa_transportista_id IS NOT NULL OR vehiculo_id IS NOT NULL
                   OR aceptada_por IS NOT NULL OR modo_asignacion IS NOT NULL) THEN
      RAISE EXCEPTION 'Rollback FASE1 ABORTADO: hay cargas con datos de empresa o vehículo. No se modificó nada.';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.vehiculos'::regclass AND attname = 'empresa_id' AND NOT attisdropped) THEN
    IF EXISTS (SELECT 1 FROM public.vehiculos WHERE empresa_id IS NOT NULL OR chofer_id IS NULL) THEN
      RAISE EXCEPTION 'Rollback FASE1 ABORTADO: hay vehículos de empresa (o sin chofer). No se modificó nada.';
    END IF;
  END IF;
END
$guarda$;

-- cargas
DROP INDEX IF EXISTS public.cargas_un_viaje_empresa_activo_por_chofer;
DROP INDEX IF EXISTS public.cargas_un_viaje_activo_por_vehiculo;
DROP INDEX IF EXISTS public.cargas_empresa_transportista_idx;
DROP INDEX IF EXISTS public.cargas_empresa_cliente_idx;
ALTER TABLE public.cargas DROP CONSTRAINT IF EXISTS cargas_modo_asignacion_check;
ALTER TABLE public.cargas
  DROP COLUMN IF EXISTS modo_asignacion,
  DROP COLUMN IF EXISTS aceptada_por,
  DROP COLUMN IF EXISTS vehiculo_id,
  DROP COLUMN IF EXISTS empresa_transportista_id,
  DROP COLUMN IF EXISTS empresa_cliente_id;

-- tablas nuevas (antes de quitar vehiculos.empresa_id y de borrar empresas, por las FK)
DROP TABLE IF EXISTS public.billetera_empresa;
DROP TABLE IF EXISTS public.viaje_asignaciones;
DROP FUNCTION IF EXISTS public.prevenir_cambio_viaje_asignacion();
DROP TABLE IF EXISTS public.chofer_contexto;
DROP TABLE IF EXISTS public.flota_habilitaciones;
DROP TABLE IF EXISTS public.documentacion_empresa;
DROP TABLE IF EXISTS public.empresa_depositos;
DROP TABLE IF EXISTS public.empresa_invitaciones;
DROP TABLE IF EXISTS public.empresa_miembros;

-- vehiculos: vuelve el NOT NULL original (la guarda garantizó que todas las filas tienen chofer_id)
DROP INDEX IF EXISTS public.vehiculos_empresa_idx;
ALTER TABLE public.vehiculos DROP CONSTRAINT IF EXISTS vehiculos_un_solo_dueno;
ALTER TABLE public.vehiculos DROP CONSTRAINT IF EXISTS vehiculos_disponibilidad_check;
ALTER TABLE public.vehiculos
  DROP COLUMN IF EXISTS disponibilidad,
  DROP COLUMN IF EXISTS empresa_id;
ALTER TABLE public.vehiculos ALTER COLUMN chofer_id SET NOT NULL;

DROP TABLE IF EXISTS public.empresas;

DO $verificacion$
BEGIN
  IF to_regclass('public.empresas') IS NOT NULL OR to_regclass('public.empresa_miembros') IS NOT NULL
     OR to_regclass('public.chofer_contexto') IS NOT NULL OR to_regclass('public.billetera_empresa') IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback FASE1 REVERTIDO: quedaron tablas del módulo.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.cargas'::regclass AND NOT attisdropped
              AND attname IN ('empresa_cliente_id', 'empresa_transportista_id', 'vehiculo_id', 'aceptada_por', 'modo_asignacion'))
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.vehiculos'::regclass AND NOT attisdropped
              AND attname IN ('empresa_id', 'disponibilidad')) THEN
    RAISE EXCEPTION 'Rollback FASE1 REVERTIDO: quedaron columnas del módulo.';
  END IF;
  IF NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.vehiculos'::regclass AND attname = 'chofer_id') THEN
    RAISE EXCEPTION 'Rollback FASE1 REVERTIDO: vehiculos.chofer_id no volvió a NOT NULL.';
  END IF;
  RAISE NOTICE 'Rollback FASE1 OK: esquema igual al previo a la fase 1 (el bucket privado vacío queda; quitarlo desde el panel si se desea).';
END
$verificacion$;

COMMIT;
