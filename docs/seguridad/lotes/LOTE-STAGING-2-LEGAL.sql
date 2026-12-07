-- LOTE STAGING 2 · SOLO en el SQL Editor de STAGING (URL con givvbdfieqobcpjuecgt).
-- Cuándo: En STAGING, para probar el alta con los documentos v2026-12 antes de producción.
-- Orden: L1. Cada migración es su propia transacción (BEGIN/COMMIT) con guardas: si una falla, el editor
-- se detiene ahí, esa no deja cambios y las anteriores quedan aplicadas. Copiar el error completo y avisar. No reintentar a ciegas.
-- Generado por scripts/produccion/armar-lotes.mjs a partir de supabase/migrations (no editar a mano).
-- Guarda de identidad: si existen las tablas backup_*_20260614 (solo producción), aborta antes de tocar nada.
DO $identidad$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\_%\_20260614') THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base parece PRODUCCIÓN (existen tablas backup_*). No se modificó nada.';
  END IF;
END $identidad$;

-- ═══════════════════ L1 · 20261205_documentos_legales_v2026_12.sql ═══════════════════
-- L1 · Publica la versión 2026-12 de Términos, Privacidad y Contrato de transportistas. ADITIVA.
-- Generado por scripts/legal/generar-migracion-version.mjs (hash = app/lib/legal/hash.ts sobre el contenido local).
-- Si el texto de algún .ts cambia, hay que volver a generar este archivo.
--
-- Qué hace, en UNA transacción: inserta las 3 filas nuevas en 'borrador'; pasa la vigente anterior de cada tipo a
-- 'reemplazado' y la nueva a 'vigente'. No borra ni modifica contenido de ninguna fila publicada.
-- Compatibilidad: el registro busca la fila por (tipo, versión), no por estado. Por eso el código anterior, que acepta la
-- versión vieja, sigue funcionando después de esta migración, y se puede aplicar ANTES de desplegar el código nuevo.
-- Rollback: no hay vuelta atrás de estado (el trigger no permite reemplazado → vigente) y no hace falta: si se vuelve al
-- código anterior, las altas siguen registrando la versión anterior, cuya fila sigue existiendo con su hash.
-- Idempotente: si la versión ya está vigente con el mismo hash, no cambia nada. Si existe con otro hash, aborta.

BEGIN;

CREATE TEMP TABLE _l1_nuevos (tipo text PRIMARY KEY, hash text NOT NULL, ruta text NOT NULL) ON COMMIT DROP;
INSERT INTO _l1_nuevos (tipo, hash, ruta) VALUES
    ('terminos', 'b07c50b0f3d522412f2c0bcdd4692ec6de306685a31c5598994a1efdbe48178b', 'app/lib/legal/terminos/v2026-12.ts'),
    ('privacidad', '07fcfe136d8e3a67574bf80772ecfa941fb52f64c189dc598465a8bbe7aa13a5', 'app/lib/legal/privacidad/v2026-12.ts'),
    ('contrato_transportista', '4d29cd8d8cefc88ea9db09ec7210d765280b4366b95718df45f45ab5edc4cbd0', 'app/lib/legal/contrato-transportista/v2026-12.ts');

DO $guarda$
DECLARE r record;
BEGIN
  FOR r IN SELECT n.tipo, n.hash, d.hash_documento FROM _l1_nuevos n
             JOIN public.documentos_legales d ON d.tipo_documento = n.tipo AND d.version = '2026-12' LOOP
    IF r.hash_documento <> r.hash THEN
      RAISE EXCEPTION 'L1 ABORTADO: % v2026-12 ya existe con otro hash (%). No se modificó nada.', r.tipo, r.hash_documento;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.tipos_documento_legal WHERE codigo IN (SELECT tipo FROM _l1_nuevos)) <> 3 THEN
    RAISE EXCEPTION 'L1 ABORTADO: faltan tipos en tipos_documento_legal. No se modificó nada.';
  END IF;
END
$guarda$;

INSERT INTO public.documentos_legales (tipo_documento, version, hash_documento, ruta_documento, estado)
SELECT tipo, '2026-12', hash, ruta, 'borrador' FROM _l1_nuevos
ON CONFLICT (tipo_documento, version) DO NOTHING;

UPDATE public.documentos_legales d SET estado = 'reemplazado'
 WHERE d.estado = 'vigente' AND d.version <> '2026-12' AND d.tipo_documento IN (SELECT tipo FROM _l1_nuevos);

UPDATE public.documentos_legales d SET estado = 'vigente'
 WHERE d.version = '2026-12' AND d.estado = 'borrador' AND d.tipo_documento IN (SELECT tipo FROM _l1_nuevos);

DO $verificacion$
BEGIN
  IF (SELECT count(*) FROM public.documentos_legales d JOIN _l1_nuevos n
        ON n.tipo = d.tipo_documento AND d.version = '2026-12' AND d.hash_documento = n.hash AND d.estado = 'vigente') <> 3 THEN
    RAISE EXCEPTION 'L1 REVERTIDO: las 3 filas v2026-12 no quedaron vigentes con el hash esperado.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.documentos_legales WHERE estado = 'vigente'
              AND tipo_documento IN (SELECT tipo FROM _l1_nuevos) AND version <> '2026-12') THEN
    RAISE EXCEPTION 'L1 REVERTIDO: quedó vigente una versión anterior.';
  END IF;
  RAISE NOTICE 'L1 OK: documentos legales v2026-12 vigentes.';
END
$verificacion$;

COMMIT;

-- FIN DEL LOTE STAGING 2: si llegaste acá sin errores, se aplicaron 1 migraciones.
SELECT 'LOTE STAGING 2 OK: L1 aplicadas' AS resultado;
