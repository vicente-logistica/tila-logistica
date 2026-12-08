-- LOTE PRODUCCION 4 · SOLO en el SQL Editor de PRODUCCIÓN (URL con imbtepvdscdtpxkleihi).
-- Cuándo: DESPUÉS de desplegar y verificar GET /api/usuarios/contrapartes. Contiene solo P1 (una transacción con guardas):
-- si falla, no deja cambios. Copiar el error completo y avisar. No reintentar a ciegas.
-- Guarda de identidad: solo corre en PRODUCCIÓN (la única base con las tablas backup_*_20260614). En otra base aborta sin tocar nada.
DO $identidad$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\_%\_20260614') THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base NO es producción (no existen las tablas backup_*_20260614). No se modificó nada.';
  END IF;
END $identidad$;

-- ═══════════════════ P1 · 20261207_usuarios_cerrar_datos_personales_anon.sql ═══════════════════
-- P1 · Cierre de datos personales — La clave pública (anon) y authenticated dejan de leer nombre, teléfono y batería de
-- public.usuarios.
--
-- Problema: C4 dejó legibles con la anon 12 columnas de usuarios, entre ellas nombre, telefono, bateria_nivel,
-- bateria_cargando y ultima_senal_at, porque el navegador las leía directo (R01 admin, R03 historial-chofer,
-- R04 historial-cliente, R07 panel-cliente). La clave pública viaja en el código de la página: cualquiera podía listar
-- nombres, teléfonos y batería de todas las cuentas que no son de administrador.
--
-- Por qué no rompe nada (con el código ya desplegado): esas cuatro lecturas pasaron a GET /api/usuarios/contrapartes
-- (service_role, sesión firmada, solo partes del viaje o administrador). Las lecturas anon que quedan (R02, R05, R06, R08)
-- usan solo id, vehiculo_activo_id, categoria_legal, online y navegador_preferido. service_role no depende de estos GRANT.
-- Realtime no se ve afectado (usuarios no está en la publicación supabase_realtime).
--
-- Cambio: solo REVOKE de SELECT sobre 5 columnas. No toca filas, policies, datos ni otras columnas.
-- ORDEN: 1) código desplegado y verificado; 2) esta migración. Antes del código, los paneles viejos dejarían de ver al chofer.
-- Rollback: supabase/rollbacks/20261207_usuarios_cerrar_datos_personales_anon.rollback.sql
-- Idempotente. Si falta alguna columna o anon tiene SELECT de TABLA (C4 no aplicada), ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  cerrar constant text[] := ARRAY['nombre', 'telefono', 'bateria_nivel', 'bateria_cargando', 'ultima_senal_at'];
  faltantes text;
BEGIN
  IF to_regclass('public.usuarios') IS NULL THEN
    RAISE EXCEPTION 'P1 ABORTADO: no existe public.usuarios. No se modificó nada.';
  END IF;
  SELECT string_agg(c, ', ') INTO faltantes
    FROM unnest(cerrar) AS c
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = 'public.usuarios'::regclass AND a.attname = c AND a.attnum > 0 AND NOT a.attisdropped);
  IF faltantes IS NOT NULL THEN
    RAISE EXCEPTION 'P1 ABORTADO: faltan columnas en public.usuarios: %. No se modificó nada.', faltantes;
  END IF;
  IF has_table_privilege('anon', 'public.usuarios', 'SELECT') OR has_table_privilege('authenticated', 'public.usuarios', 'SELECT') THEN
    RAISE EXCEPTION 'P1 ABORTADO: anon o authenticated tienen SELECT de TABLA en usuarios (¿C4 sin aplicar?). No se modificó nada.';
  END IF;
  RAISE NOTICE 'P1: estado previo confirmado (privilegios por columna). Se cierran nombre, teléfono y batería.';
END
$guarda$;

REVOKE SELECT (nombre, telefono, bateria_nivel, bateria_cargando, ultima_senal_at) ON TABLE public.usuarios FROM anon, authenticated;

-- Verificación: las 5 columnas cerradas para anon y authenticated (incluye permisos heredados de PUBLIC), y las que el
-- navegador sigue usando, abiertas. Si algo no cierra, se revierte todo.
DO $verificacion$
DECLARE
  cerrar constant text[] := ARRAY['nombre', 'telefono', 'bateria_nivel', 'bateria_cargando', 'ultima_senal_at'];
  siguen constant text[] := ARRAY['id', 'vehiculo_activo_id', 'categoria_legal', 'online', 'navegador_preferido'];
  c text;
BEGIN
  FOREACH c IN ARRAY cerrar LOOP
    IF has_column_privilege('anon', 'public.usuarios', c, 'SELECT') OR has_column_privilege('authenticated', 'public.usuarios', c, 'SELECT') THEN
      RAISE EXCEPTION 'P1 REVERTIDO: usuarios.% sigue legible con la clave pública (¿grant a PUBLIC?).', c;
    END IF;
  END LOOP;
  FOREACH c IN ARRAY siguen LOOP
    IF NOT has_column_privilege('anon', 'public.usuarios', c, 'SELECT') THEN
      RAISE EXCEPTION 'P1 REVERTIDO: usuarios.% dejó de ser legible y el navegador la necesita.', c;
    END IF;
  END LOOP;
  RAISE NOTICE 'P1 OK: la clave pública ya no lee nombre, teléfono ni batería de usuarios.';
END
$verificacion$;

COMMIT;
