-- E1 · Eliminación de cuentas — MODELO (tablas y configuración). ADITIVA.
--
-- Qué agrega (nada existente cambia de comportamiento):
--   · configuracion_eliminacion      — plazo legal configurable (Ley 25.326 art. 16: 5 días hábiles), feriados y límites
--                                      anti-abuso del formulario web. Una sola fila (id = 1).
--   · politica_retencion_datos       — política de conservación CONFIGURABLE por categoría de datos (acción, plazo en
--                                      meses, base legal y si el plazo está validado jurídicamente o es provisorio).
--   · solicitudes_eliminacion_cuenta — registro y seguimiento de cada solicitud (canal, verificación, bloqueos,
--                                      excepciones justificadas, reclamo abierto, conciliación económica, resultado).
--   · retenciones_baja               — qué se conservó de cada cuenta eliminada, por qué y hasta cuándo.
--   · intentos_eliminacion_web       — intentos del formulario público, SOLO con claves HMAC (sin email ni IP en claro).
--   · usuarios.anonimizado_at        — columna NULLABLE: marca la anonimización irreversible. NULL = como hoy.
--
-- Acceso: TODAS las tablas nuevas solo para service_role (RLS activo, sin policies; REVOKE a anon y authenticated, que
-- en Supabase reciben privilegios por defecto sobre tablas nuevas de public).
--
-- No escribe ni borra ninguna fila existente. Solo inserta la configuración inicial y la política inicial.
-- Rollback: supabase/rollbacks/20261203_eliminacion_cuentas_modelo.rollback.sql (se niega si hay solicitudes).
-- Idempotente.

BEGIN;

-- ── 1. Configuración del procedimiento ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.configuracion_eliminacion (
  id                        smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  plazo_dias_habiles        integer     NOT NULL DEFAULT 5  CHECK (plazo_dias_habiles BETWEEN 1 AND 60),
  feriados                  date[]      NOT NULL DEFAULT '{}',
  web_max_fallidos_cuenta   integer     NOT NULL DEFAULT 5  CHECK (web_max_fallidos_cuenta BETWEEN 1 AND 100),
  web_max_fallidos_origen   integer     NOT NULL DEFAULT 20 CHECK (web_max_fallidos_origen BETWEEN 1 AND 1000),
  web_ventana_minutos       integer     NOT NULL DEFAULT 60 CHECK (web_ventana_minutos BETWEEN 5 AND 1440),
  intentos_conservar_dias   integer     NOT NULL DEFAULT 30 CHECK (intentos_conservar_dias BETWEEN 1 AND 365),
  updated_at                timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.configuracion_eliminacion (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ── 2. Política de conservación por categoría ────────────────────────────────────────────────────────────────────────
-- accion:
--   eliminar_inmediato   → se borra/anonimiza al ejecutar la baja.
--   conservar_plazo      → se conserva hasta (fecha de ejecución + plazo_meses) y después se purga.
--   conservar_revision   → se conserva hasta el plazo y al vencer queda para REVISIÓN MANUAL (no se purga sola:
--                          registros contables de viajes, consentimientos inmutables).
-- estado_validacion: 'definido' (decidido por TILA) o 'pendiente_validacion_juridica' (valor provisorio).
CREATE TABLE IF NOT EXISTS public.politica_retencion_datos (
  categoria          text        PRIMARY KEY CHECK (categoria ~ '^[a-z_]{3,60}$'),
  descripcion        text        NOT NULL CHECK (char_length(descripcion) BETWEEN 3 AND 300),
  accion             text        NOT NULL CHECK (accion IN ('eliminar_inmediato', 'conservar_plazo', 'conservar_revision')),
  plazo_meses        integer     NULL CHECK (plazo_meses IS NULL OR plazo_meses BETWEEN 1 AND 240),
  base_legal         text        NOT NULL CHECK (char_length(base_legal) BETWEEN 3 AND 300),
  estado_validacion  text        NOT NULL CHECK (estado_validacion IN ('definido', 'pendiente_validacion_juridica')),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT politica_plazo_coherente CHECK ((accion = 'eliminar_inmediato') = (plazo_meses IS NULL))
);

INSERT INTO public.politica_retencion_datos (categoria, descripcion, accion, plazo_meses, base_legal, estado_validacion) VALUES
  ('datos_cuenta',               'Perfil: nombre, email, contraseña, teléfono, DNI, domicilio, datos del vehículo en el perfil, batería, zona.', 'eliminar_inmediato', NULL, 'Ley 25.326 art. 16 (supresión). No hay obligación que exija conservarlos.', 'definido'),
  ('documentacion_transportista','Documentación habilitante del transportista y sus archivos (DNI, licencia, antecedentes, seguro, VTV).',        'eliminar_inmediato', NULL, 'Ley 25.326 art. 16. Su finalidad (validación) cesa con la cuenta.', 'definido'),
  ('vehiculos',                  'Vehículos propios del transportista, sus documentos y fotos.',                                                  'eliminar_inmediato', NULL, 'Ley 25.326 art. 16.', 'definido'),
  ('gps_viaje',                  'Última posición, velocidad y señal GPS guardadas en viajes del transportista.',                                'eliminar_inmediato', NULL, 'Ley 25.326 art. 4 (datos no necesarios para la finalidad).', 'definido'),
  ('identidad_fiscal',           'Nombre y documento/CUIT de quien tuvo operaciones económicas (respaldo de pagos, comisiones y liquidaciones).', 'conservar_plazo', 120, 'Documentación contable: 10 años (CCyC art. 328; Ley 11.683). Plazo definido por TILA.', 'definido'),
  ('cobro_transportista',        'CBU/CVU, alias, banco y titular usados para liquidar viajes al transportista.',                                'conservar_plazo', 120, 'Respaldo de liquidaciones: 10 años (CCyC art. 328). Plazo definido por TILA.', 'definido'),
  ('registros_operaciones',      'Viajes, montos, pagos (identificadores de Mercado Pago), billetera y paradas.',                                 'conservar_revision', 120, 'Documentación contable y obligaciones comerciales: 10 años (CCyC art. 328).', 'definido'),
  ('chat_mensajes',              'Contenido de los mensajes enviados por el usuario (el remitente se anonimiza al ejecutar).',                    'conservar_plazo', 12,  'PROVISORIO: prueba ante reclamos. Pendiente de validación jurídica.', 'pendiente_validacion_juridica'),
  ('evidencias_viaje',           'Fotos y datos de evidencia de retiro/entrega cargados por el usuario.',                                         'conservar_plazo', 12,  'PROVISORIO: prueba del servicio ante reclamos. Pendiente de validación jurídica.', 'pendiente_validacion_juridica'),
  ('consentimientos_legales',    'Registro de aceptación de Términos/Privacidad/Contrato (fecha, versión, hash, IP, user-agent). Tabla inmutable.', 'conservar_revision', 60, 'PROVISORIO: prueba del consentimiento (CCyC art. 2560). Pendiente de validación jurídica.', 'pendiente_validacion_juridica'),
  ('solicitud_eliminacion',      'Registro de la propia solicitud de eliminación (sin datos personales: id técnico, fechas, estado).',            'conservar_revision', 60, 'PROVISORIO: acreditar el cumplimiento del art. 16. Pendiente de validación jurídica.', 'pendiente_validacion_juridica')
ON CONFLICT (categoria) DO NOTHING;

-- ── 3. Solicitudes ───────────────────────────────────────────────────────────────────────────────────────────────────
-- estado:
--   pendiente_verificacion → recibida por email/manual; el admin todavía no verificó la identidad (no bloquea nada).
--   confirmada             → identidad verificada y voluntad confirmada: la cuenta NO inicia operaciones nuevas
--                            (trigger de E2); los viajes activos siguen. Se ejecuta cuando no quedan bloqueos.
--   ejecutada              → anonimización hecha (IRREVERSIBLE).
--   cancelada / rechazada  → cerradas sin ejecutar.
CREATE TABLE IF NOT EXISTS public.solicitudes_eliminacion_cuenta (
  id                        bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id                uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  canal                     text        NOT NULL CHECK (canal IN ('app', 'web', 'email_manual')),
  verificacion              text        NOT NULL CHECK (verificacion IN ('sesion_y_password', 'password_web', 'manual_admin')),
  estado                    text        NOT NULL DEFAULT 'confirmada'
                                        CHECK (estado IN ('pendiente_verificacion', 'confirmada', 'ejecutada', 'cancelada', 'rechazada')),
  recibida_at               timestamptz NOT NULL DEFAULT now(),
  confirmada_at             timestamptz NULL,
  fecha_limite              date        NULL,
  bloqueos                  jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(bloqueos) = 'array'),
  bloqueos_evaluados_at     timestamptz NULL,
  excepciones               jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(excepciones) = 'array'),
  reclamo_abierto           boolean     NOT NULL DEFAULT false,
  reclamo_motivo            text        NULL CHECK (reclamo_motivo IS NULL OR char_length(reclamo_motivo) <= 500),
  conciliacion_confirmada   boolean     NOT NULL DEFAULT false,
  conciliacion_por          uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  conciliacion_at           timestamptz NULL,
  nota_verificacion         text        NULL CHECK (nota_verificacion IS NULL OR char_length(nota_verificacion) <= 1000),
  resuelta_por              uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  motivo_cierre             text        NULL CHECK (motivo_cierre IS NULL OR char_length(motivo_cierre) <= 500),
  ejecutada_at              timestamptz NULL,
  cerrada_at                timestamptz NULL,
  resumen_ejecucion         jsonb       NULL,
  archivos_pendientes       jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(archivos_pendientes) = 'array'),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solicitud_confirmacion_coherente CHECK (estado = 'pendiente_verificacion' OR estado IN ('cancelada', 'rechazada') OR confirmada_at IS NOT NULL),
  CONSTRAINT solicitud_ejecucion_coherente    CHECK ((estado = 'ejecutada') = (ejecutada_at IS NOT NULL)),
  CONSTRAINT solicitud_manual_con_nota        CHECK (verificacion <> 'manual_admin' OR estado = 'pendiente_verificacion' OR estado IN ('cancelada', 'rechazada') OR nota_verificacion IS NOT NULL)
);
-- Una sola solicitud ABIERTA por usuario: un reintento no crea otra (idempotencia por diseño).
CREATE UNIQUE INDEX IF NOT EXISTS ux_eliminacion_abierta_por_usuario
  ON public.solicitudes_eliminacion_cuenta (usuario_id) WHERE estado IN ('pendiente_verificacion', 'confirmada');
CREATE INDEX IF NOT EXISTS solicitudes_eliminacion_estado_idx ON public.solicitudes_eliminacion_cuenta (estado, fecha_limite);

-- ── 4. Retenciones (lo que se conservó al ejecutar) ──────────────────────────────────────────────────────────────────
-- `datos` SOLO para identidad_fiscal y cobro_transportista (lo mínimo); el resto guarda una referencia sin datos
-- personales (cantidades). Al purgar, `datos` queda en NULL.
CREATE TABLE IF NOT EXISTS public.retenciones_baja (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  solicitud_id     bigint      NOT NULL REFERENCES public.solicitudes_eliminacion_cuenta(id) ON DELETE RESTRICT,
  usuario_id       uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  categoria        text        NOT NULL REFERENCES public.politica_retencion_datos(categoria) ON DELETE RESTRICT,
  referencia       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  datos            jsonb       NULL,
  base_legal       text        NOT NULL,
  conservar_hasta  date        NOT NULL,
  estado           text        NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'purgada', 'requiere_revision_manual')),
  purgada_at       timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retencion_datos_solo_minimos CHECK (datos IS NULL OR categoria IN ('identidad_fiscal', 'cobro_transportista')),
  CONSTRAINT retencion_purgada_sin_datos  CHECK (estado <> 'purgada' OR datos IS NULL),
  CONSTRAINT retencion_unica_por_categoria UNIQUE (solicitud_id, categoria)
);
CREATE INDEX IF NOT EXISTS retenciones_baja_vencimiento_idx ON public.retenciones_baja (estado, conservar_hasta);

-- ── 5. Intentos del formulario público (anti-abuso, sin datos personales en claro) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.intentos_eliminacion_web (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clave_cuenta text        NOT NULL CHECK (clave_cuenta ~ '^[0-9a-f]{64}$'),
  clave_origen text        NULL     CHECK (clave_origen IS NULL OR clave_origen ~ '^[0-9a-f]{64}$'),
  exito        boolean     NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intentos_eliminacion_cuenta_idx ON public.intentos_eliminacion_web (clave_cuenta, created_at DESC);
CREATE INDEX IF NOT EXISTS intentos_eliminacion_origen_idx ON public.intentos_eliminacion_web (clave_origen, created_at DESC);

-- ── 6. Marca de anonimización en usuarios (nullable: NULL = comportamiento de hoy) ───────────────────────────────────
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS anonimizado_at timestamptz NULL;

-- ── 7. Acceso: solo service_role ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.configuracion_eliminacion      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.politica_retencion_datos       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitudes_eliminacion_cuenta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retenciones_baja               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intentos_eliminacion_web       ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.configuracion_eliminacion, public.politica_retencion_datos, public.solicitudes_eliminacion_cuenta,
                    public.retenciones_baja, public.intentos_eliminacion_web FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.configuracion_eliminacion, public.politica_retencion_datos,
                                      public.solicitudes_eliminacion_cuenta, public.retenciones_baja TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.intentos_eliminacion_web TO service_role;

-- ── 8. Verificación: si algo quedó mal, se revierte todo ─────────────────────────────────────────────────────────────
DO $verificacion$
DECLARE
  t text;
  tablas text[] := ARRAY['configuracion_eliminacion', 'politica_retencion_datos', 'solicitudes_eliminacion_cuenta',
                         'retenciones_baja', 'intentos_eliminacion_web'];
BEGIN
  FOREACH t IN ARRAY tablas LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'E1 REVERTIDO: % sin RLS.', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT') OR has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT') OR has_table_privilege('authenticated', 'public.' || t, 'INSERT') THEN
      RAISE EXCEPTION 'E1 REVERTIDO: la clave pública tiene acceso a %.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION 'E1 REVERTIDO: % no debe tener policies.', t;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.configuracion_eliminacion) <> 1 THEN
    RAISE EXCEPTION 'E1 REVERTIDO: configuracion_eliminacion debe tener exactamente 1 fila.';
  END IF;
  IF (SELECT count(*) FROM public.politica_retencion_datos) < 11 THEN
    RAISE EXCEPTION 'E1 REVERTIDO: faltan categorías en politica_retencion_datos.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'usuarios' AND column_name = 'anonimizado_at' AND is_nullable = 'YES') THEN
    RAISE EXCEPTION 'E1 REVERTIDO: falta usuarios.anonimizado_at (nullable).';
  END IF;
  RAISE NOTICE 'E1 OK: modelo de eliminación de cuentas creado, solo service_role.';
END
$verificacion$;

COMMIT;
