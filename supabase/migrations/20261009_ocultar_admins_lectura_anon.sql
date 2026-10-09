-- C3 · Fase 0 de seguridad (contención) — Oculta las filas de ADMINISTRADORES a la lectura anónima de public.usuarios.
--
-- Problema: la policy "anon_select_usuarios" (to anon, using (true)) deja que cualquiera con la clave pública
-- (anon, incluida en el bundle del navegador) lea el id de un admin. Ese id, enviado como x-user-id, abre las rutas
-- /api/admin/* (toma de cuentas vía reset-password, hoy bloqueada además por la regla C1 del Firewall de Vercel).
--
-- Cambio: la MISMA policy pasa a filtrar las filas con rol = 'admin'. Nada más cambia: mismo nombre, mismo rol (anon),
-- mismo comando (SELECT), sigue siendo PERMISSIVE.
--
-- Por qué no rompe nada: ninguna pantalla lee filas de admins con la anon (inventario en
-- scripts/staging/smoke/consultas-anon-frontend.mjs: el navegador lee choferes, clientes y la fila propia del chofer;
-- el panel admin carga sus datos por la API, que usa service_role y no pasa por RLS).
--
-- Se combina con C4 (20261009_usuarios_columnas_lectura_anon.sql), que le quita a anon el permiso de leer `rol`.
-- La condición de una policy NO exige que el rol que consulta tenga SELECT sobre las columnas que la policy usa;
-- igual se VERIFICA en staging (regresion-anon.mjs con --aplicadas=C3,C4) antes de producción.
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Antes de producción: VERIFICAR-ESTADO-PREVIO.sql (docs/seguridad/fase0/) debe dar ok en la fila C3.
-- Rollback: supabase/rollbacks/20261009_ocultar_admins_lectura_anon.rollback.sql
--
-- Idempotente: si ya está aplicada, no cambia nada. Si la policy no tiene la forma esperada, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_politica integer;
  condicion text;
  n_otras integer;
BEGIN
  SELECT count(*), max(qual) INTO n_politica, condicion
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios'
     AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[];

  IF n_politica <> 1 THEN
    RAISE EXCEPTION 'C3 ABORTADO: no existe la policy anon_select_usuarios (SELECT, PERMISSIVE, rol anon). No se modificó nada.';
  END IF;

  IF condicion = 'true' THEN
    RAISE NOTICE 'C3: estado previo confirmado (anon_select_usuarios usa true). Se aplica el cambio.';
  ELSIF condicion LIKE '%COALESCE(rol%' AND condicion LIKE '%<>%' AND condicion LIKE '%admin%' THEN
    RAISE NOTICE 'C3: ya estaba aplicada (condición actual: %). Se reaplica sin cambios.', condicion;
  ELSE
    RAISE EXCEPTION 'C3 ABORTADO: anon_select_usuarios tiene una condición inesperada (%). No se modificó nada.', condicion;
  END IF;

  -- Las policies PERMISSIVE se combinan con OR: otra policy de SELECT abierta para anon anularía el efecto de C3.
  SELECT count(*) INTO n_otras
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname <> 'anon_select_usuarios'
     AND cmd IN ('SELECT', 'ALL') AND permissive = 'PERMISSIVE'
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n_otras > 0 THEN
    RAISE EXCEPTION 'C3 ABORTADO: hay % policy(s) PERMISSIVE de SELECT adicionales para anon en usuarios; C3 no tendría efecto. No se modificó nada.', n_otras;
  END IF;
END
$guarda$;

ALTER POLICY "anon_select_usuarios" ON public.usuarios
  USING (COALESCE(rol, '') <> 'admin');

-- Verificación dentro de la misma transacción: si el resultado no es el esperado, se revierte todo.
DO $verificacion$
DECLARE
  condicion text;
BEGIN
  SELECT qual INTO condicion
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_select_usuarios';
  IF condicion IS NULL OR condicion = 'true' OR condicion NOT LIKE '%admin%' THEN
    RAISE EXCEPTION 'C3 REVERTIDO: la verificación posterior falló (condición: %).', condicion;
  END IF;
  RAISE NOTICE 'C3 OK: anon_select_usuarios = %', condicion;
END
$verificacion$;

COMMIT;
