-- ROLLBACK de C2 — supabase/migrations/20260929_restringir_update_anon_usuarios.sql
-- ⚠ SOLO EMERGENCIA. Reabre la escritura anónima sobre public.usuarios (incluida la columna `rol`):
--   vuelve el riesgo de que cualquiera con la clave pública se convierta en admin.
-- Usarlo solo si, tras aplicar C2, algo del navegador dejó de funcionar y no se puede corregir de otra forma.
--
-- Restaura el estado FUNCIONAL previo: la policy permisiva de UPDATE (texto exacto de producción) + el GRANT de UPDATE.
-- A propósito NO restaura DELETE ni TRUNCATE (C2 también los quitó): no los usa ningún flujo, DELETE no tiene policy
-- y TRUNCATE ignora RLS. Si hiciera falta el estado EXACTO anterior, descomentar la línea marcada abajo.
-- Nunca otorga más de lo que existía antes de C2.
--
-- Guarda (para no AMPLIAR permisos por error): solo actúa si la base está en el estado que deja C2 (sin la policy y
-- sin UPDATE para anon). Si ya está revertida, no hace nada. Cualquier estado mixto → ABORTA sin tocar nada.
-- Procedimiento y verificación: docs/seguridad/03-FASE0-CONTENCION.md (sección Rollback).

BEGIN;

DO $rollback$
DECLARE
  hay_policy boolean := EXISTS (SELECT 1 FROM pg_policies
                                 WHERE schemaname = 'public' AND tablename = 'usuarios' AND policyname = 'anon_update_usuarios_permisivo');
  hay_update boolean := has_table_privilege('anon', 'public.usuarios', 'UPDATE');
BEGIN
  IF hay_policy AND hay_update THEN
    RAISE NOTICE 'Rollback C2: la policy y el UPDATE ya existen (estado previo a C2). No hay nada que revertir.';
  ELSIF NOT hay_policy AND NOT hay_update THEN
    CREATE POLICY "anon_update_usuarios_permisivo" ON public.usuarios
      AS PERMISSIVE
      FOR UPDATE
      TO anon
      USING (true)
      WITH CHECK (true);
    RAISE NOTICE 'Rollback C2: estado posterior a C2 confirmado; policy anon_update_usuarios_permisivo recreada.';
  ELSE
    RAISE EXCEPTION 'Rollback C2 ABORTADO: estado inesperado (policy=%, UPDATE anon=%). Revisar con VERIFICAR-ESTADO-POSTERIOR.sql. No se modificó nada.',
      hay_policy, hay_update;
  END IF;
END
$rollback$;

GRANT UPDATE ON TABLE public.usuarios TO anon, authenticated;
-- Estado EXACTO anterior (no recomendado): GRANT DELETE, TRUNCATE ON TABLE public.usuarios TO anon, authenticated;

DO $verificacion$
BEGIN
  IF NOT has_table_privilege('anon', 'public.usuarios', 'UPDATE') THEN
    RAISE EXCEPTION 'Rollback C2 REVERTIDO: anon sigue sin UPDATE sobre usuarios.';
  END IF;
  IF has_table_privilege('anon', 'public.usuarios', 'UPDATE WITH GRANT OPTION') THEN
    RAISE EXCEPTION 'Rollback C2 REVERTIDO: anon quedó con GRANT OPTION (más que el estado previo).';
  END IF;
  RAISE NOTICE 'Rollback C2 OK: escritura anónima de usuarios restaurada (estado previo a C2).';
END
$verificacion$;

COMMIT;
