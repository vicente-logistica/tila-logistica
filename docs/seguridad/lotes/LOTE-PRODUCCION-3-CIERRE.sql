-- LOTE PRODUCCION 3 · SOLO en el SQL Editor de PRODUCCIÓN (URL con imbtepvdscdtpxkleihi).
-- Cuándo: DESPUÉS del lote 2 y de su verificación. Luego R1 en el panel (Realtime público desactivado).
-- Orden: S1 → S2 → S3 → S4 → S6 → S7. Cada migración es su propia transacción (BEGIN/COMMIT) con guardas: si una falla, el editor
-- se detiene ahí, esa no deja cambios y las anteriores quedan aplicadas. Copiar el error completo y avisar. No reintentar a ciegas.
-- Generado por scripts/produccion/armar-lotes.mjs a partir de supabase/migrations (no editar a mano).
-- Guarda de identidad: solo corre en PRODUCCIÓN (la única base con las tablas backup_*_20260614). En otra base aborta sin tocar nada.
DO $identidad$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\_%\_20260614') THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base NO es producción (no existen las tablas backup_*_20260614). No se modificó nada.';
  END IF;
END $identidad$;

-- ═══════════════════ S1 · 20261010_cerrar_lectura_anon_vehiculos.sql ═══════════════════
-- S1 · Pre-fase 5 de seguridad — Cierra la lectura anónima de public.vehiculos.
--
-- Problema: la policy "vehiculos_select_anon" (FOR SELECT TO anon USING (true)) y el GRANT ALL a anon/authenticated dejan
-- que cualquiera con la clave pública lea TODOS los vehículos (patentes, dueños, referencias a cédula verde, seguro y VTV) y,
-- con el módulo de empresas, la flota de cada empresa (empresa_id, disponibilidad). BLOQUEANTE de la fase 5.
--
-- Por qué no rompe nada (con el código de docs/seguridad/05-CIERRE-VEHICULOS-DOCUMENTACION.md ya desplegado): el navegador
-- ya no lee `vehiculos`; lo hacen GET /api/chofer/vehiculos y GET /api/cargas/vehiculos-cliente con service_role y sesión
-- firmada. Las escrituras ya eran por API (service_role). service_role no depende de policies ni de estos GRANT.
--
-- ORDEN: 1) código desplegado y verificado; 2) STAGING + regresión; 3) producción. NO aplicar antes del código: los paneles
-- de versiones anteriores leen con la anon y dejarían de ver vehículos.
-- Rollback: supabase/rollbacks/20261010_cerrar_lectura_anon_vehiculos.rollback.sql
-- Idempotente: si la policy ya no existe se saltea. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer; n_ok integer;
BEGIN
  IF to_regclass('public.vehiculos') IS NULL THEN
    RAISE EXCEPTION 'S1 ABORTADO: no existe public.vehiculos. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.vehiculos'::regclass) THEN
    RAISE EXCEPTION 'S1 ABORTADO: public.vehiculos debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos' AND policyname = 'vehiculos_select_anon';
  SELECT count(*) INTO n_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos' AND policyname = 'vehiculos_select_anon'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[] AND qual = 'true';
  IF n_total > 0 AND n_ok <> 1 THEN
    RAISE EXCEPTION 'S1 ABORTADO: vehiculos_select_anon existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S1: vehiculos_select_anon %.', CASE WHEN n_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "vehiculos_select_anon" ON public.vehiculos;
-- Defensa en profundidad: sin privilegios de tabla para los roles de la clave pública (hoy tienen ALL; RLS negaba escrituras).
REVOKE ALL ON TABLE public.vehiculos FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'vehiculos'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S1 REVERTIDO: sigue habiendo % policy(s) de vehiculos para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.vehiculos', 'SELECT') OR has_table_privilege('authenticated', 'public.vehiculos', 'SELECT') THEN
    RAISE EXCEPTION 'S1 REVERTIDO: anon o authenticated conservan SELECT sobre public.vehiculos.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.vehiculos', 'SELECT') THEN
    RAISE EXCEPTION 'S1 REVERTIDO: service_role perdió SELECT sobre public.vehiculos (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S1 OK: la clave pública ya no lee public.vehiculos; service_role intacto.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ S2 · 20261010_cerrar_lectura_anon_documentacion_chofer.sql ═══════════════════
-- S2 · Pre-fase 5 de seguridad — Cierra la lectura anónima de public.documentacion_chofer.
--
-- Problema: la policy "documentacion_chofer_select_anon" (FOR SELECT TO anon USING (true)) y el GRANT ALL a anon/authenticated
-- dejan que cualquiera con la clave pública lea la documentación de TODOS los choferes: referencias a DNI, licencia,
-- antecedentes, seguro, cédula verde, VTV, fotos del vehículo y el código de antecedentes penales.
--
-- Por qué no rompe nada (con el código de docs/seguridad/05-CIERRE-VEHICULOS-DOCUMENTACION.md ya desplegado): el navegador
-- ya no lee `documentacion_chofer`; lo hacen GET /api/chofer/documentacion (el chofer) y
-- GET /api/admin/choferes/[id]/documentacion (admin) con service_role y sesión firmada. Las escrituras ya eran por API.
--
-- ORDEN: 1) código desplegado y verificado; 2) STAGING + regresión; 3) producción. NO aplicar antes del código: los paneles
-- de versiones anteriores leen con la anon y dejarían de ver la documentación (y no dejarían ponerse en línea a choferes).
-- Rollback: supabase/rollbacks/20261010_cerrar_lectura_anon_documentacion_chofer.rollback.sql
-- Idempotente: si la policy ya no existe se saltea. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer; n_ok integer;
BEGIN
  IF to_regclass('public.documentacion_chofer') IS NULL THEN
    RAISE EXCEPTION 'S2 ABORTADO: no existe public.documentacion_chofer. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.documentacion_chofer'::regclass) THEN
    RAISE EXCEPTION 'S2 ABORTADO: public.documentacion_chofer debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer' AND policyname = 'documentacion_chofer_select_anon';
  SELECT count(*) INTO n_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer' AND policyname = 'documentacion_chofer_select_anon'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[] AND qual = 'true';
  IF n_total > 0 AND n_ok <> 1 THEN
    RAISE EXCEPTION 'S2 ABORTADO: documentacion_chofer_select_anon existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S2: documentacion_chofer_select_anon %.', CASE WHEN n_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "documentacion_chofer_select_anon" ON public.documentacion_chofer;
-- Defensa en profundidad: sin privilegios de tabla para los roles de la clave pública (hoy tienen ALL; RLS negaba escrituras).
REVOKE ALL ON TABLE public.documentacion_chofer FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'documentacion_chofer'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S2 REVERTIDO: sigue habiendo % policy(s) de documentacion_chofer para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.documentacion_chofer', 'SELECT') OR has_table_privilege('authenticated', 'public.documentacion_chofer', 'SELECT') THEN
    RAISE EXCEPTION 'S2 REVERTIDO: anon o authenticated conservan SELECT sobre public.documentacion_chofer.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.documentacion_chofer', 'SELECT') THEN
    RAISE EXCEPTION 'S2 REVERTIDO: service_role perdió SELECT sobre public.documentacion_chofer (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S2 OK: la clave pública ya no lee public.documentacion_chofer; service_role intacto.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ S3 · 20261010_buckets_privados_choferes_vehiculos.sql ═══════════════════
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

-- ═══════════════════ S4 · 20261011_cerrar_acceso_anon_viaje_evidencias.sql ═══════════════════
-- S4 · Pre-fase 5 de seguridad — Cierra el acceso PÚBLICO a los datos de evidencias (no solo a sus fotos, que cierra S3).
--
-- Problema: "viaje_evidencias_select" (FOR SELECT TO public USING (true)) y el GRANT ALL a anon/authenticated dejan que
-- cualquiera con la clave pública lea TODAS las evidencias: nombres de quien entregó y recibió, observaciones, coordenadas,
-- eventos de cada viaje y referencias de fotos. "viaje_evidencias_insert" (C5B) deja además crear evidencias falsas.
--
-- Por qué no rompe nada: el navegador ya no lee `viaje_evidencias` (el admin usa GET /api/admin/evidencias con sesión
-- firmada) y las evidencias se crean por POST /api/cargas/evidencia con service_role. No hay Realtime ni funciones de base
-- sobre esta tabla.
--
-- ORDEN: después de C5B de la fase 0 (C5B verifica que exista viaje_evidencias_select: si S4 va antes, C5B aborta sin tocar
-- nada) y con el código desplegado. STAGING primero.
-- Rollback: supabase/rollbacks/20261011_cerrar_acceso_anon_viaje_evidencias.rollback.sql
-- Idempotente. Si alguna policy existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_sel_total integer; n_sel_ok integer; n_ins_total integer; n_ins_ok integer;
BEGIN
  IF to_regclass('public.viaje_evidencias') IS NULL THEN
    RAISE EXCEPTION 'S4 ABORTADO: no existe public.viaje_evidencias. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.viaje_evidencias'::regclass) THEN
    RAISE EXCEPTION 'S4 ABORTADO: public.viaje_evidencias debe tener RLS activo. No se modificó nada.';
  END IF;
  SELECT count(*) INTO n_sel_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select';
  SELECT count(*) INTO n_sel_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_select'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND qual = 'true';
  SELECT count(*) INTO n_ins_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert';
  SELECT count(*) INTO n_ins_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias' AND policyname = 'viaje_evidencias_insert'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[] AND with_check = 'true';
  IF n_sel_total > 0 AND n_sel_ok <> 1 THEN
    RAISE EXCEPTION 'S4 ABORTADO: viaje_evidencias_select existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_ins_total > 0 AND n_ins_ok <> 1 THEN
    RAISE EXCEPTION 'S4 ABORTADO: viaje_evidencias_insert existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S4: viaje_evidencias_select %; viaje_evidencias_insert %.',
    CASE WHEN n_sel_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_ins_total = 0 THEN 'ya no existía (C5B aplicada)' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "viaje_evidencias_select" ON public.viaje_evidencias;
DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public.viaje_evidencias;
REVOKE ALL ON TABLE public.viaje_evidencias FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.viaje_evidencias_id_seq FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'viaje_evidencias'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S4 REVERTIDO: sigue habiendo % policy(s) de viaje_evidencias para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.viaje_evidencias', 'SELECT') OR has_table_privilege('anon', 'public.viaje_evidencias', 'INSERT')
     OR has_table_privilege('authenticated', 'public.viaje_evidencias', 'SELECT') THEN
    RAISE EXCEPTION 'S4 REVERTIDO: la clave pública conserva privilegios sobre public.viaje_evidencias.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.viaje_evidencias', 'INSERT') THEN
    RAISE EXCEPTION 'S4 REVERTIDO: service_role perdió INSERT sobre public.viaje_evidencias (no debía tocarse).';
  END IF;
  RAISE NOTICE 'S4 OK: la clave pública ya no lee ni crea evidencias; service_role intacto.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ S6 · 20261012_cerrar_acceso_anon_paradas_viaje.sql ═══════════════════
-- S6 · Pre-fase 5 de seguridad — Cierra el acceso PÚBLICO a `paradas_viaje` (lectura y modificación).
--
-- Problema: "permitir leer paradas anon y authenticated" (FOR SELECT USING (true)) y "permitir actualizar paradas anon y
-- authenticated" (FOR UPDATE USING (true) WITH CHECK (true)), más el GRANT ALL a anon/authenticated, dejan que cualquiera
-- con la clave pública lea las direcciones de retiro y entrega (con coordenadas) de TODOS los viajes y marque o cambie
-- paradas de cualquier viaje. "permitir insertar paradas …" la retira C5B (fase 0); si siguiera, se retira acá.
--
-- Por qué no rompe nada: el navegador ya no toca `paradas_viaje`. Lee por GET /api/cargas/paradas (solo cargas que el
-- usuario puede ver) y completa paradas por POST /api/cargas/paradas/completar (solo el chofer asignado, viaje en curso);
-- ambas con service_role. Las paradas se crean al publicar (service_role). La tabla NO está en la publicación de Realtime
-- (docs/staging/sql/07-realtime.sql) y no hay funciones ni triggers sobre ella.
--
-- ORDEN: con el código desplegado y DESPUÉS de C5B de la fase 0 (C5B verifica que existan las policies de SELECT/UPDATE de
-- paradas: si S6 va antes, C5B aborta sin tocar nada, y alcanza con S6). STAGING primero.
-- Rollback: supabase/rollbacks/20261012_cerrar_acceso_anon_paradas_viaje.rollback.sql
-- Idempotente. Si alguna policy existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_sel_total integer; n_sel_ok integer; n_upd_total integer; n_upd_ok integer; n_ins_total integer; n_ins_ok integer;
BEGIN
  IF to_regclass('public.paradas_viaje') IS NULL THEN
    RAISE EXCEPTION 'S6 ABORTADO: no existe public.paradas_viaje. No se modificó nada.';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.paradas_viaje'::regclass) THEN
    RAISE EXCEPTION 'S6 ABORTADO: public.paradas_viaje debe tener RLS activo. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_sel_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir leer paradas anon y authenticated';
  SELECT count(*) INTO n_sel_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir leer paradas anon y authenticated'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND qual = 'true';

  SELECT count(*) INTO n_upd_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir actualizar paradas anon y authenticated';
  SELECT count(*) INTO n_upd_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir actualizar paradas anon y authenticated'
     AND cmd = 'UPDATE' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND qual = 'true' AND with_check = 'true';

  SELECT count(*) INTO n_ins_total FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated';
  SELECT count(*) INTO n_ins_ok FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje' AND policyname = 'permitir insertar paradas anon y authenticated'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles @> ARRAY['anon', 'authenticated']::name[]
     AND cardinality(roles) = 2 AND with_check = 'true';

  IF n_sel_total > 0 AND n_sel_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir leer paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_upd_total > 0 AND n_upd_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir actualizar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  IF n_ins_total > 0 AND n_ins_ok <> 1 THEN
    RAISE EXCEPTION 'S6 ABORTADO: "permitir insertar paradas anon y authenticated" existe con una definición inesperada. No se modificó nada.';
  END IF;
  RAISE NOTICE 'S6: lectura %; actualización %; alta %.',
    CASE WHEN n_sel_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_upd_total = 0 THEN 'ya no existía' ELSE 'confirmada, se elimina' END,
    CASE WHEN n_ins_total = 0 THEN 'ya no existía (C5B aplicada)' ELSE 'confirmada, se elimina' END;
END
$guarda$;

DROP POLICY IF EXISTS "permitir leer paradas anon y authenticated" ON public.paradas_viaje;
DROP POLICY IF EXISTS "permitir actualizar paradas anon y authenticated" ON public.paradas_viaje;
DROP POLICY IF EXISTS "permitir insertar paradas anon y authenticated" ON public.paradas_viaje;
REVOKE ALL ON TABLE public.paradas_viaje FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.paradas_viaje_id_seq FROM anon, authenticated;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'paradas_viaje'
     AND ('anon' = ANY (roles) OR 'authenticated' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'S6 REVERTIDO: sigue habiendo % policy(s) de paradas_viaje para anon/authenticated/public.', n;
  END IF;
  IF has_table_privilege('anon', 'public.paradas_viaje', 'SELECT') OR has_table_privilege('anon', 'public.paradas_viaje', 'UPDATE')
     OR has_table_privilege('anon', 'public.paradas_viaje', 'INSERT') OR has_table_privilege('authenticated', 'public.paradas_viaje', 'SELECT') THEN
    RAISE EXCEPTION 'S6 REVERTIDO: la clave pública conserva privilegios sobre public.paradas_viaje.';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.paradas_viaje', 'SELECT')
          AND has_table_privilege('service_role', 'public.paradas_viaje', 'INSERT')
          AND has_table_privilege('service_role', 'public.paradas_viaje', 'UPDATE')) THEN
    RAISE EXCEPTION 'S6 REVERTIDO: service_role perdió privilegios sobre public.paradas_viaje (no debían tocarse).';
  END IF;
  RAISE NOTICE 'S6 OK: la clave pública ya no lee, crea ni modifica paradas; service_role intacto.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ S7 · 20261012_quitar_tablas_realtime_publico.sql ═══════════════════
-- S7 · Pre-fase 5 de seguridad — Saca `cargas` y `mensajes_viaje` de la publicación de Realtime (`supabase_realtime`).
--
-- Contexto: el navegador se suscribe con la clave anon a postgres_changes de cargas, mensajes_viaje, usuarios y
-- paradas_viaje. Producción publica solo cargas y mensajes_viaje (docs/staging/sql/07-realtime.sql), ambas con RLS activo y
-- SIN policies, así que la anon no debería recibir filas. Pero cualquiera con la clave pública puede abrir esas
-- suscripciones, y el código asume en comentarios que "llega el evento con payload vacío" (metadatos de actividad por
-- viaje). Ninguna pantalla depende de Realtime: todas tienen polling (chat 3–4 s, panel cliente 5 s, chofer 10 s, admin
-- 30 s). Sacarlas de la publicación cierra la superficie sin depender de cómo Realtime evalúe RLS.
--
-- Efecto visible: ninguno esperado (las suscripciones quedan abiertas pero sin eventos; actualiza el polling). Verificar en
-- STAGING antes (§8 de docs/seguridad/07-PLAN-DESPLIEGUE-SEGURIDAD.md): si algo dependiera de un evento, se nota como una
-- demora de hasta el intervalo de polling, no como un error.
-- NO toca: Broadcast/Presence (se cierran desde el panel: Realtime → "Allow public access" desactivado; paso de config).
-- Rollback: supabase/rollbacks/20261012_quitar_tablas_realtime_publico.rollback.sql
-- Idempotente.

BEGIN;

DO $guarda$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'S7 ABORTADO: no existe la publicación supabase_realtime. No se modificó nada.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
              AND tablename NOT IN ('cargas', 'mensajes_viaje')) THEN
    RAISE EXCEPTION 'S7 ABORTADO: la publicación tiene tablas inesperadas (distinta de la foto de producción). No se modificó nada.';
  END IF;
END
$guarda$;

DO $quitar$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cargas', 'mensajes_viaje'] LOOP
    IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
      RAISE NOTICE 'S7: % sale de supabase_realtime.', t;
    ELSE
      RAISE NOTICE 'S7: % ya no estaba publicada.', t;
    END IF;
  END LOOP;
END
$quitar$;

DO $verificacion$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public') THEN
    RAISE EXCEPTION 'S7 REVERTIDO: supabase_realtime sigue publicando tablas de public.';
  END IF;
  RAISE NOTICE 'S7 OK: Realtime ya no emite cambios de tablas de public.';
END
$verificacion$;

COMMIT;

-- FIN DEL LOTE PRODUCCION 3: si llegaste acá sin errores, se aplicaron 6 migraciones.
SELECT 'LOTE PRODUCCION 3 OK: S1 S2 S3 S4 S6 S7 aplicadas' AS resultado;
