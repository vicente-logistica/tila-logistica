-- S3 · Pre-fase 5 de seguridad — Buckets PRIVADOS para documentos de choferes, vehículos y fotos de evidencia.
--
-- Problema: "documentacion-choferes" y "vehiculos" son PÚBLICOS y storage.objects tiene 6 policies que dejan a
-- anon/authenticated LEER, SUBIR y SOBRESCRIBIR cualquier archivo (DNI, licencias, antecedentes, seguros, VTV, fotos).
--
-- Qué hace: public = false en ambos buckets y elimina las 6 policies. No borra archivos ni toca otros buckets.
-- Después: solo service_role lee y firma (URLs firmadas); las subidas usan tokens firmados emitidos por el servidor;
-- las referencias guardadas (formato .../object/public/...) no se reescriben: el servidor las convierte.
--
-- ORDEN: 1) código desplegado (subidas y lecturas firmadas), verificado también en Android; 2) STAGING; 3) producción.
-- VERIFICAR EN STAGING que el SQL Editor pueda modificar storage.buckets y las policies de storage.objects; si no, hacerlo
-- desde el panel (bucket → Public desactivado; borrar las 6 policies).
-- Rollback: supabase/rollbacks/20261010_buckets_privados_choferes_vehiculos.rollback.sql
-- Idempotente. Si alguna de las 6 policies existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_buckets integer; n_raras integer;
BEGIN
  SELECT count(*) INTO n_buckets FROM storage.buckets WHERE id IN ('documentacion-choferes', 'vehiculos');
  IF n_buckets <> 2 THEN
    RAISE EXCEPTION 'S3 ABORTADO: no existen los buckets documentacion-choferes y vehiculos. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_raras FROM pg_policies p
    JOIN (VALUES
      ('Public read documentacion choferes',    'SELECT', 'documentacion-choferes'),
      ('Public read vehiculos',                 'SELECT', 'vehiculos'),
      ('Public updates documentacion choferes', 'UPDATE', 'documentacion-choferes'),
      ('Public updates vehiculos',              'UPDATE', 'vehiculos'),
      ('Public uploads documentacion choferes', 'INSERT', 'documentacion-choferes'),
      ('Public uploads vehiculos',              'INSERT', 'vehiculos')
    ) AS e(nombre, comando, bucket) ON p.policyname = e.nombre
   WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
     AND NOT (p.cmd = e.comando AND p.permissive = 'PERMISSIVE'
              AND p.roles @> ARRAY['anon', 'authenticated']::name[] AND cardinality(p.roles) = 2
              AND coalesce(p.qual, p.with_check) = format('(bucket_id = %L::text)', e.bucket));
  IF n_raras > 0 THEN
    RAISE EXCEPTION 'S3 ABORTADO: % policy(s) de storage.objects con una definición inesperada. No se modificó nada.', n_raras;
  END IF;
END
$guarda$;

UPDATE storage.buckets SET public = false WHERE id IN ('documentacion-choferes', 'vehiculos');

DROP POLICY IF EXISTS "Public read documentacion choferes"    ON storage.objects;
DROP POLICY IF EXISTS "Public read vehiculos"                 ON storage.objects;
DROP POLICY IF EXISTS "Public updates documentacion choferes" ON storage.objects;
DROP POLICY IF EXISTS "Public updates vehiculos"              ON storage.objects;
DROP POLICY IF EXISTS "Public uploads documentacion choferes" ON storage.objects;
DROP POLICY IF EXISTS "Public uploads vehiculos"              ON storage.objects;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM storage.buckets WHERE id IN ('documentacion-choferes', 'vehiculos') AND public;
  IF n > 0 THEN
    RAISE EXCEPTION 'S3 REVERTIDO: % bucket(s) siguen públicos.', n;
  END IF;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND (coalesce(qual, '') LIKE '%''documentacion-choferes''%' OR coalesce(with_check, '') LIKE '%''documentacion-choferes''%'
       OR coalesce(qual, '') LIKE '%''vehiculos''%' OR coalesce(with_check, '') LIKE '%''vehiculos''%');
  IF n > 0 THEN
    RAISE EXCEPTION 'S3 REVERTIDO: quedan % policy(s) de storage.objects sobre estos buckets.', n;
  END IF;
  RAISE NOTICE 'S3 OK: documentacion-choferes y vehiculos privados, sin policies para la clave pública.';
END
$verificacion$;

COMMIT;
