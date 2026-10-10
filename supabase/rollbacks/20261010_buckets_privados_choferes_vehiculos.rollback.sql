-- ROLLBACK de S3 — supabase/migrations/20261010_buckets_privados_choferes_vehiculos.sql
-- Vuelve a dejar ambos buckets PÚBLICOS y recrea las 6 policies con su texto EXACTO de producción (foto del 2026-09-19,
-- docs/staging/sql/08-storage.sql). Reabre lectura y escritura anónimas: usarlo SOLO si, tras S3, subir o ver documentos
-- dejó de funcionar. El código nuevo funciona igual con buckets públicos: no hace falta revertir el código.
-- Idempotente: cada policy se crea solo si no existe.

BEGIN;

UPDATE storage.buckets SET public = true WHERE id IN ('documentacion-choferes', 'vehiculos');

DO $rollback$
DECLARE
  p record;
BEGIN
  FOR p IN SELECT * FROM (VALUES
      ('Public read documentacion choferes',    'SELECT', 'documentacion-choferes'),
      ('Public read vehiculos',                 'SELECT', 'vehiculos'),
      ('Public updates documentacion choferes', 'UPDATE', 'documentacion-choferes'),
      ('Public updates vehiculos',              'UPDATE', 'vehiculos'),
      ('Public uploads documentacion choferes', 'INSERT', 'documentacion-choferes'),
      ('Public uploads vehiculos',              'INSERT', 'vehiculos')
    ) AS e(nombre, comando, bucket)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = p.nombre) THEN
      RAISE NOTICE 'Rollback S3: "%" ya existe; no se recrea.', p.nombre;
    ELSIF p.comando = 'SELECT' THEN
      EXECUTE format('CREATE POLICY %I ON storage.objects AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((bucket_id = %L::text))', p.nombre, p.bucket);
    ELSIF p.comando = 'UPDATE' THEN
      EXECUTE format('CREATE POLICY %I ON storage.objects AS PERMISSIVE FOR UPDATE TO anon, authenticated USING ((bucket_id = %L::text)) WITH CHECK ((bucket_id = %L::text))', p.nombre, p.bucket, p.bucket);
    ELSE
      EXECUTE format('CREATE POLICY %I ON storage.objects AS PERMISSIVE FOR INSERT TO anon, authenticated WITH CHECK ((bucket_id = %L::text))', p.nombre, p.bucket);
    END IF;
  END LOOP;
END
$rollback$;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM storage.buckets WHERE id IN ('documentacion-choferes', 'vehiculos') AND public;
  IF n <> 2 THEN
    RAISE EXCEPTION 'Rollback S3 REVERTIDO: se esperaban 2 buckets públicos y hay %.', n;
  END IF;
  SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname IN ('Public read documentacion choferes', 'Public read vehiculos', 'Public updates documentacion choferes',
                        'Public updates vehiculos', 'Public uploads documentacion choferes', 'Public uploads vehiculos');
  IF n <> 6 THEN
    RAISE EXCEPTION 'Rollback S3 REVERTIDO: se esperaban 6 policies y hay %.', n;
  END IF;
  RAISE NOTICE 'Rollback S3 OK.';
END
$verificacion$;

COMMIT;
