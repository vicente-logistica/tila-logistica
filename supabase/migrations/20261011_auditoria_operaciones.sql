-- S5 · Pre-fase 5 de seguridad — Tabla de AUDITORÍA de operaciones sensibles.
--
-- Uso inicial: lo que todavía puede hacer un cliente SUSPENDIDO (ver su historial, cancelar sus cargas), siempre con sesión
-- firmada (app/lib/auditoria.ts). Mientras la tabla no exista, el código deja una línea `[auditoria]` en los logs y la
-- operación del usuario sigue.
--
-- Acceso: SOLO service_role. RLS activo y sin policies; sin privilegios para anon/authenticated. Solo se insertan filas
-- (no hay UPDATE ni DELETE desde el código).
-- Rollback: supabase/rollbacks/20261011_auditoria_operaciones.rollback.sql
-- Idempotente.

BEGIN;

CREATE TABLE IF NOT EXISTS public.auditoria_operaciones (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id    uuid        NOT NULL,
  rol           text,
  accion        text        NOT NULL CHECK (char_length(accion) BETWEEN 1 AND 60),
  recurso       text        CHECK (recurso IS NULL OR char_length(recurso) <= 200),
  estado_cuenta text,
  fuente_sesion text,
  detalle       jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auditoria_operaciones_usuario_fecha ON public.auditoria_operaciones (usuario_id, created_at DESC);

ALTER TABLE public.auditoria_operaciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auditoria_operaciones FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.auditoria_operaciones TO service_role;

DO $verificacion$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.auditoria_operaciones'::regclass) THEN
    RAISE EXCEPTION 'S5 REVERTIDO: auditoria_operaciones sin RLS.';
  END IF;
  IF has_table_privilege('anon', 'public.auditoria_operaciones', 'SELECT') OR has_table_privilege('authenticated', 'public.auditoria_operaciones', 'SELECT') THEN
    RAISE EXCEPTION 'S5 REVERTIDO: la clave pública puede leer la auditoría.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auditoria_operaciones') THEN
    RAISE EXCEPTION 'S5 REVERTIDO: auditoria_operaciones no debe tener policies.';
  END IF;
  RAISE NOTICE 'S5 OK: auditoria_operaciones creada, solo service_role.';
END
$verificacion$;

COMMIT;
