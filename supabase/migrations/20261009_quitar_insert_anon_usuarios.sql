-- C5A · Fase 0 de seguridad (contención) — Retira la policy de INSERT anónimo en public.usuarios.
--
-- Problema: "anon_insert_usuarios_no_admin" (to anon, with check rol ∈ {cliente, chofer}) deja que cualquiera con la
-- clave pública cree usuarios salteando el registro de la app (validaciones, consentimientos legales, hash de contraseña).
--
-- Por qué no rompe nada: el registro NO usa la anon. /api/usuarios/registro-cliente y
-- /api/usuarios/registro-chofer-usuario insertan con service_role (que no pasa por RLS). Ningún componente del
-- navegador inserta en usuarios (inventario: scripts/staging/smoke/consultas-anon-frontend.mjs).
--
-- Solo se elimina la policy. Con RLS activo y sin policy de INSERT, el INSERT anónimo queda rechazado (42501).
-- No se toca el GRANT de INSERT (queda para una etapa posterior; sin policy no tiene efecto).
--
-- ORDEN: aplicar primero en STAGING y correr la regresión (docs/seguridad/03-FASE0-CONTENCION.md).
-- Rollback: supabase/rollbacks/20261009_quitar_insert_anon_usuarios.rollback.sql
-- Idempotente: si la policy ya no existe, no hace nada. Si existe con OTRA definición, ABORTA sin tocar nada.

BEGIN;

DO $guarda$
DECLARE
  n_total integer;
  n_esperada integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relname = 'usuarios' AND c.relrowsecurity) THEN
    RAISE EXCEPTION 'C5A ABORTADO: public.usuarios no tiene RLS activo; quitar la policy no bloquearía el INSERT. No se modificó nada.';
  END IF;

  SELECT count(*) INTO n_total
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin';
  SELECT count(*) INTO n_esperada
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_insert_usuarios_no_admin'
     AND cmd = 'INSERT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['anon']::name[]
     AND with_check LIKE '%cliente%' AND with_check LIKE '%chofer%';

  IF n_total = 0 THEN
    RAISE NOTICE 'C5A: la policy ya no existe (¿ya aplicada?). No se hace nada.';
  ELSIF n_esperada = 1 THEN
    RAISE NOTICE 'C5A: estado previo confirmado. Se elimina la policy.';
  ELSE
    RAISE EXCEPTION 'C5A ABORTADO: anon_insert_usuarios_no_admin existe con una definición inesperada. No se modificó nada.';
  END IF;
END
$guarda$;

DROP POLICY IF EXISTS "anon_insert_usuarios_no_admin" ON public.usuarios;

DO $verificacion$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'usuarios' AND cmd IN ('INSERT', 'ALL')
     AND ('anon' = ANY (roles) OR 'public' = ANY (roles));
  IF n > 0 THEN
    RAISE EXCEPTION 'C5A REVERTIDO: sigue habiendo % policy(s) de INSERT para anon en usuarios.', n;
  END IF;
  RAISE NOTICE 'C5A OK: anon ya no tiene ninguna policy de INSERT en usuarios.';
END
$verificacion$;

COMMIT;
