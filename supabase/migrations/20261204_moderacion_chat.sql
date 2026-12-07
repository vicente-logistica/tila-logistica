-- M1 · Moderación del chat entre usuarios (política de contenido generado por usuarios de Google Play). ADITIVA.
--
-- Qué agrega (nada existente cambia de comportamiento):
--   · reportes_contenido — denuncias de mensajes o usuarios del chat de un viaje, con copia del mensaje denunciado
--                          (el admin la revisa aunque el autor lo borre) y su resolución por un admin.
--   · bloqueos_usuarios  — bloqueo entre dos usuarios: el bloqueado no puede escribirle por el chat del viaje y el que
--                          bloquea deja de ver sus mensajes. El soporte de TILA no se puede bloquear.
--
-- Acceso: solo service_role (RLS activo, sin policies; REVOKE a anon y authenticated, también sobre las secuencias).
-- No escribe ni borra ninguna fila existente.
-- Rollback: supabase/rollbacks/20261204_moderacion_chat.rollback.sql (se niega si hay denuncias).
-- Idempotente.

BEGIN;

CREATE TABLE IF NOT EXISTS public.reportes_contenido (
  id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  denunciante_id  uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  denunciado_id   uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  viaje_id        bigint      NULL,
  mensaje_id      uuid        NULL,
  mensaje_texto   text        NULL CHECK (mensaje_texto IS NULL OR char_length(mensaje_texto) <= 4000),
  motivo          text        NOT NULL CHECK (motivo IN ('acoso_o_amenazas', 'lenguaje_ofensivo', 'contenido_sexual',
                                                         'discriminacion', 'spam_o_fraude', 'otro')),
  detalle         text        NULL CHECK (detalle IS NULL OR char_length(detalle) <= 500),
  estado          text        NOT NULL DEFAULT 'pendiente'
                              CHECK (estado IN ('pendiente', 'resuelto_sin_accion', 'resuelto_con_accion')),
  resolucion      text        NULL CHECK (resolucion IS NULL OR char_length(resolucion) <= 500),
  resuelto_por    uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  resuelto_at     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reporte_no_a_si_mismo   CHECK (denunciante_id <> denunciado_id),
  CONSTRAINT reporte_resuelto_coherente CHECK ((estado = 'pendiente') = (resuelto_at IS NULL))
);
-- Una sola denuncia por mensaje y denunciante (un doble clic no duplica).
CREATE UNIQUE INDEX IF NOT EXISTS ux_reporte_mensaje_denunciante
  ON public.reportes_contenido (denunciante_id, mensaje_id) WHERE mensaje_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS reportes_contenido_estado_idx ON public.reportes_contenido (estado, created_at DESC);

CREATE TABLE IF NOT EXISTS public.bloqueos_usuarios (
  bloqueador_id  uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  bloqueado_id   uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bloqueador_id, bloqueado_id),
  CONSTRAINT bloqueo_no_a_si_mismo CHECK (bloqueador_id <> bloqueado_id)
);
CREATE INDEX IF NOT EXISTS bloqueos_usuarios_bloqueado_idx ON public.bloqueos_usuarios (bloqueado_id);

ALTER TABLE public.reportes_contenido ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bloqueos_usuarios  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reportes_contenido, public.bloqueos_usuarios FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.reportes_contenido_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.reportes_contenido TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.bloqueos_usuarios TO service_role;

DO $verificacion$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reportes_contenido', 'bloqueos_usuarios'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'M1 REVERTIDO: % sin RLS.', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') OR has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT') OR has_table_privilege('authenticated', 'public.' || t, 'INSERT') THEN
      RAISE EXCEPTION 'M1 REVERTIDO: la clave pública tiene acceso a %.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION 'M1 REVERTIDO: % no debe tener policies.', t;
    END IF;
  END LOOP;
  IF has_sequence_privilege('anon', 'public.reportes_contenido_id_seq', 'USAGE') THEN
    RAISE EXCEPTION 'M1 REVERTIDO: anon conserva USAGE sobre la secuencia de reportes_contenido.';
  END IF;
  RAISE NOTICE 'M1 OK: denuncias y bloqueos del chat creados, solo service_role.';
END
$verificacion$;

COMMIT;
