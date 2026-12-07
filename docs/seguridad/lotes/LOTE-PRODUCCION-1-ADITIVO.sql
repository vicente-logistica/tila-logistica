-- LOTE PRODUCCION 1 · SOLO en el SQL Editor de PRODUCCIÓN (URL con imbtepvdscdtpxkleihi).
-- Cuándo: ANTES de desplegar el código nuevo (respaldo hecho y autorización expresa).
-- Orden: S5 → E1 → E2 → M1 → L1. Cada migración es su propia transacción (BEGIN/COMMIT) con guardas: si una falla, el editor
-- se detiene ahí, esa no deja cambios y las anteriores quedan aplicadas. Copiar el error completo y avisar. No reintentar a ciegas.
-- Generado por scripts/produccion/armar-lotes.mjs a partir de supabase/migrations (no editar a mano).
-- Guarda de identidad: solo corre en PRODUCCIÓN (la única base con las tablas backup_*_20260614). En otra base aborta sin tocar nada.
DO $identidad$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\_%\_20260614') THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base NO es producción (no existen las tablas backup_*_20260614). No se modificó nada.';
  END IF;
END $identidad$;

-- ═══════════════════ S5 · 20261011_auditoria_operaciones.sql ═══════════════════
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

-- ═══════════════════ E1 · 20261203_eliminacion_cuentas_modelo.sql ═══════════════════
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

-- ═══════════════════ E2 · 20261203_eliminacion_cuentas_funciones.sql ═══════════════════
-- E2 · Eliminación de cuentas — FUNCIONES y TRIGGER. Requiere E1 (20261203_eliminacion_cuentas_modelo.sql).
--
--   · eliminacion_evaluar_bloqueos(usuario, solicitud) → jsonb con los motivos que impiden ejecutar HOY (viajes activos,
--     pagos en revisión, conciliación económica sin confirmar, titularidad de empresa con miembros, reclamo abierto).
--   · ejecutar_eliminacion_cuenta(solicitud, actor)   → anonimización IRREVERSIBLE en UNA transacción. Vuelve a evaluar
--     los bloqueos con la fila del usuario bloqueada (FOR UPDATE): si aparece un viaje nuevo, no ejecuta. Idempotente:
--     una solicitud ya ejecutada devuelve el resultado guardado. Devuelve los archivos de Storage a borrar (el borrado
--     se hace desde el servidor con la API de Storage: storage.objects no admite DELETE por SQL).
--   · purgar_retenciones_vencidas(hoy)                → aplica la política al vencer cada plazo (respeta reclamos abiertos).
--   · impedir_operacion_nueva_con_baja()              → trigger en cargas: una cuenta con solicitud CONFIRMADA (o ya
--     anonimizada) no publica cargas nuevas ni se le asigna un viaje nuevo. Los viajes activos siguen (el trigger solo
--     mira INSERT y cambios de chofer_id; GPS, estados, pagos y evidencias no lo disparan). Sin solicitud confirmada es
--     un no-op: el comportamiento actual no cambia.
--
-- Carreras: el trigger toma FOR KEY SHARE sobre la fila del usuario y la ejecución toma FOR UPDATE. O el viaje nuevo
-- se confirma antes (y la ejecución lo ve como bloqueo) o la ejecución termina antes (y el viaje nuevo se rechaza).
--
-- Permisos: EXECUTE solo para service_role. El trigger es SECURITY DEFINER (con search_path fijo) para que funcione igual
-- sin importar qué rol inserte o actualice cargas (no rompe a ningún cliente existente).
-- Rollback: supabase/rollbacks/20261203_eliminacion_cuentas_funciones.rollback.sql
-- Idempotente.

BEGIN;

-- ── 1. Bloqueos ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Listas de estados: deben coincidir con app/lib/eliminacion/reglas.ts (lo verifica supabase/tests/eliminacionCuentas.test.mjs).
CREATE OR REPLACE FUNCTION public.eliminacion_evaluar_bloqueos(p_usuario uuid, p_solicitud bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_bloqueos jsonb := '[]'::jsonb;
  v_n integer;
  v_rol text;
  v_activos_cliente text[] := ARRAY['pendiente_pago', 'pendiente', 'Chofer asignado', 'En camino', 'Carga retirada',
                                    'En ruta', 'Descarga completada', 'Cancelado por chofer', 'Incidencia'];
  v_activos_chofer  text[] := ARRAY['Chofer asignado', 'En camino', 'Carga retirada', 'En ruta', 'Descarga completada',
                                    'Incidencia'];
  v_conciliacion boolean := false;
  v_reclamo boolean := false;
  v_requiere_conciliacion boolean;
BEGIN
  SELECT rol INTO v_rol FROM public.usuarios WHERE id = p_usuario;
  IF NOT FOUND THEN
    RETURN jsonb_build_array(jsonb_build_object('codigo', 'usuario_inexistente'));
  END IF;
  IF v_rol = 'admin' THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'rol_admin');
  END IF;

  IF p_solicitud IS NOT NULL THEN
    SELECT conciliacion_confirmada, reclamo_abierto INTO v_conciliacion, v_reclamo
      FROM public.solicitudes_eliminacion_cuenta WHERE id = p_solicitud;
  END IF;

  SELECT count(*) INTO v_n FROM public.cargas WHERE cliente_id = p_usuario::text AND estado = ANY (v_activos_cliente);
  IF v_n > 0 THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'viaje_activo_cliente', 'cantidad', v_n);
  END IF;

  SELECT count(*) INTO v_n FROM public.cargas WHERE chofer_id = p_usuario::text AND estado = ANY (v_activos_chofer);
  IF v_n > 0 THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'viaje_activo_transportista', 'cantidad', v_n);
  END IF;

  SELECT count(*) INTO v_n FROM public.cargas WHERE cliente_id = p_usuario::text AND pago_estado = 'requiere_revision';
  IF v_n > 0 THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'pago_en_revision', 'cantidad', v_n);
  END IF;

  -- Conciliación económica: billetera del transportista (no registra qué se liquidó) o pagos de viajes cancelados
  -- (posibles reintegros). La confirma un admin; hasta entonces no se ejecuta.
  v_requiere_conciliacion :=
       EXISTS (SELECT 1 FROM public.billetera_chofer WHERE chofer_id = p_usuario::text)
    OR EXISTS (SELECT 1 FROM public.cargas WHERE cliente_id = p_usuario::text AND pago_estado = 'pagado' AND estado ILIKE 'Cancelad%');
  IF v_requiere_conciliacion AND NOT coalesce(v_conciliacion, false) THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'conciliacion_pendiente');
  END IF;

  IF to_regclass('public.empresa_miembros') IS NOT NULL THEN
    SELECT count(*) INTO v_n
      FROM public.empresa_miembros t
     WHERE t.usuario_id = p_usuario AND t.estado = 'activo' AND 'titular' = ANY (t.roles)
       AND EXISTS (SELECT 1 FROM public.empresa_miembros o
                    WHERE o.empresa_id = t.empresa_id AND o.usuario_id <> p_usuario AND o.estado = 'activo');
    IF v_n > 0 THEN
      v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'titular_empresa_con_miembros', 'cantidad', v_n);
    END IF;
  END IF;

  IF coalesce(v_reclamo, false) THEN
    v_bloqueos := v_bloqueos || jsonb_build_object('codigo', 'reclamo_abierto');
  END IF;

  RETURN v_bloqueos;
END
$fn$;

-- ── 2. Trigger: sin operaciones nuevas con baja confirmada ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.impedir_operacion_nueva_con_baja()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id text;
  v_uuid uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_id := NEW.cliente_id;
  ELSE
    -- Solo un CAMBIO real de chofer (asignación/reasignación). Mismo chofer o NULL (liberación): no aplica.
    IF NEW.chofer_id IS NULL OR NEW.chofer_id IS NOT DISTINCT FROM OLD.chofer_id THEN
      RETURN NEW;
    END IF;
    v_id := NEW.chofer_id;
  END IF;

  IF v_id IS NULL OR v_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NEW;
  END IF;
  v_uuid := v_id::uuid;

  -- Serializa contra ejecutar_eliminacion_cuenta (que toma FOR UPDATE sobre la misma fila).
  PERFORM 1 FROM public.usuarios WHERE id = v_uuid FOR KEY SHARE;

  IF EXISTS (SELECT 1 FROM public.usuarios WHERE id = v_uuid AND anonimizado_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.solicitudes_eliminacion_cuenta WHERE usuario_id = v_uuid AND estado = 'confirmada') THEN
    RAISE EXCEPTION 'TILA_BAJA_CONFIRMADA: la cuenta tiene una solicitud de eliminación confirmada y no puede iniciar operaciones nuevas.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_baja_impide_publicar ON public.cargas;
CREATE TRIGGER trg_baja_impide_publicar
  BEFORE INSERT ON public.cargas
  FOR EACH ROW EXECUTE FUNCTION public.impedir_operacion_nueva_con_baja();

DROP TRIGGER IF EXISTS trg_baja_impide_asignar ON public.cargas;
CREATE TRIGGER trg_baja_impide_asignar
  BEFORE UPDATE OF chofer_id ON public.cargas
  FOR EACH ROW EXECUTE FUNCTION public.impedir_operacion_nueva_con_baja();

-- ── 3. Ejecución (anonimización irreversible) ────────────────────────────────────────────────────────────────────────
-- Clasificación de columnas de usuarios: debe coincidir con app/lib/eliminacion/reglas.ts. Si la tabla tiene una
-- columna que no figura en ninguna de las dos listas, la ejecución ABORTA (nunca anonimiza "a medias").
CREATE OR REPLACE FUNCTION public.ejecutar_eliminacion_cuenta(p_solicitud bigint, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  s public.solicitudes_eliminacion_cuenta%ROWTYPE;
  u public.usuarios%ROWTYPE;
  v_cols_conservar text[] := ARRAY['id', 'rol', 'created_at', 'acepta_terminos', 'fecha_aceptacion_terminos',
                                   'estado_validacion', 'estado_aprobacion', 'estado_doc', 'eliminado', 'online',
                                   'anonimizado_at'];
  v_cols_anonimizar text[] := ARRAY['nombre', 'email', 'password', 'telefono', 'cuit', 'contacto', 'direccion', 'deposito',
                                    'dni', 'cuit_cuil', 'licencia', 'cnrt_ruta', 'antecedentes', 'patente', 'vehiculo',
                                    'capacidad_carga', 'seguro_vehiculo', 'seguro_carga', 'vtv_rto', 'metodo_cobro',
                                    'alias_cbu_cvu', 'titular_cuenta', 'banco_billetera', 'zona_operativa',
                                    'bateria_nivel', 'bateria_cargando', 'ultima_senal_at', 'categoria_legal',
                                    'tipo_vehiculo', 'tipo_carroceria', 'navegador_preferido', 'vehiculo_activo_id'];
  v_sin_clasificar text[];
  v_bloqueos jsonb;
  v_archivos jsonb := '[]'::jsonb;
  v_resumen jsonb;
  v_hoy date := current_date;
  v_email_anon text;
  v_tiene_ops boolean;
  v_n_docs integer := 0;
  v_n_veh integer := 0;
  v_n_msg integer := 0;
  v_n_gps integer := 0;
  v_n_evid integer := 0;
  v_n_cons integer := 0;
  v_n_ret integer := 0;
  v_tmp integer;
  p record;
BEGIN
  SELECT * INTO s FROM public.solicitudes_eliminacion_cuenta WHERE id = p_solicitud FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'solicitud_inexistente');
  END IF;
  IF s.estado = 'ejecutada' THEN
    RETURN jsonb_build_object('ok', true, 'ya_ejecutada', true, 'usuario_id', s.usuario_id,
                              'archivos', s.archivos_pendientes, 'resumen', s.resumen_ejecucion);
  END IF;
  IF s.estado <> 'confirmada' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'estado_invalido', 'estado', s.estado);
  END IF;
  IF p_actor IS NULL OR p_actor = s.usuario_id OR NOT EXISTS (
       SELECT 1 FROM public.usuarios WHERE id = p_actor AND rol = 'admin' AND NOT coalesce(eliminado, false)
          AND coalesce(estado_aprobacion, '') <> 'bloqueado') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'actor_no_autorizado');
  END IF;

  SELECT * INTO u FROM public.usuarios WHERE id = s.usuario_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'usuario_inexistente');
  END IF;
  IF u.anonimizado_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'usuario_ya_anonimizado');
  END IF;

  SELECT array_agg(c.column_name::text ORDER BY c.column_name) INTO v_sin_clasificar
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = 'usuarios'
     AND NOT (c.column_name::text = ANY (v_cols_conservar || v_cols_anonimizar));
  IF v_sin_clasificar IS NOT NULL THEN
    RAISE EXCEPTION 'ELIMINACION_ABORTADA: columnas de usuarios sin clasificar: %. Actualizar la clasificación antes de ejecutar.',
      array_to_string(v_sin_clasificar, ', ');
  END IF;

  v_bloqueos := public.eliminacion_evaluar_bloqueos(s.usuario_id, s.id);
  IF jsonb_array_length(v_bloqueos) > 0 THEN
    UPDATE public.solicitudes_eliminacion_cuenta
       SET bloqueos = v_bloqueos, bloqueos_evaluados_at = now(), updated_at = now()
     WHERE id = s.id;
    RETURN jsonb_build_object('ok', false, 'error', 'bloqueos', 'bloqueos', v_bloqueos);
  END IF;

  v_email_anon := 'baja-' || u.id::text || '@eliminado.invalid';
  v_tiene_ops := EXISTS (SELECT 1 FROM public.cargas WHERE cliente_id = u.id::text AND (pago_estado = 'pagado' OR mp_payment_id IS NOT NULL))
              OR EXISTS (SELECT 1 FROM public.cargas WHERE chofer_id = u.id::text AND estado = 'Viaje finalizado')
              OR EXISTS (SELECT 1 FROM public.billetera_chofer WHERE chofer_id = u.id::text);

  -- ── Retenciones (según la política vigente; nada se conserva si la categoría está en eliminar_inmediato) ──
  FOR p IN SELECT * FROM public.politica_retencion_datos WHERE accion <> 'eliminar_inmediato' LOOP
    IF p.categoria = 'identidad_fiscal' AND v_tiene_ops THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, datos, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria, jsonb_build_object('rol', u.rol),
              jsonb_strip_nulls(jsonb_build_object('nombre', u.nombre, 'dni', u.dni, 'cuit_cuil', u.cuit_cuil, 'cuit', u.cuit)),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'cobro_transportista'
          AND EXISTS (SELECT 1 FROM public.billetera_chofer WHERE chofer_id = u.id::text)
          AND coalesce(u.alias_cbu_cvu, u.titular_cuenta, u.banco_billetera, u.metodo_cobro) IS NOT NULL THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, datos, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria, '{}'::jsonb,
              jsonb_strip_nulls(jsonb_build_object('alias_cbu_cvu', u.alias_cbu_cvu, 'titular_cuenta', u.titular_cuenta,
                                                   'banco_billetera', u.banco_billetera, 'metodo_cobro', u.metodo_cobro)),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'registros_operaciones' AND (
            EXISTS (SELECT 1 FROM public.cargas WHERE cliente_id = u.id::text OR chofer_id = u.id::text)
            OR EXISTS (SELECT 1 FROM public.billetera_chofer WHERE chofer_id = u.id::text)) THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria, jsonb_build_object(
                'cargas_cliente', (SELECT count(*) FROM public.cargas WHERE cliente_id = u.id::text),
                'cargas_transportista', (SELECT count(*) FROM public.cargas WHERE chofer_id = u.id::text),
                'movimientos_billetera', (SELECT count(*) FROM public.billetera_chofer WHERE chofer_id = u.id::text)),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'chat_mensajes' AND EXISTS (SELECT 1 FROM public.mensajes_viaje WHERE remitente_id = u.id) THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria,
              jsonb_build_object('mensajes', (SELECT count(*) FROM public.mensajes_viaje WHERE remitente_id = u.id)),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'evidencias_viaje' AND EXISTS (SELECT 1 FROM public.viaje_evidencias WHERE usuario_id = u.id) THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria,
              jsonb_build_object('evidencias', (SELECT count(*) FROM public.viaje_evidencias WHERE usuario_id = u.id)),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'consentimientos_legales' AND EXISTS (SELECT 1 FROM public.consentimientos_legales WHERE usuario_id = u.id) THEN
      SELECT count(*) INTO v_n_cons FROM public.consentimientos_legales WHERE usuario_id = u.id;
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria, jsonb_build_object('consentimientos', v_n_cons),
              p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    ELSIF p.categoria = 'solicitud_eliminacion' THEN
      INSERT INTO public.retenciones_baja (solicitud_id, usuario_id, categoria, referencia, base_legal, conservar_hasta)
      VALUES (s.id, u.id, p.categoria, '{}'::jsonb, p.base_legal, (v_hoy + make_interval(months => p.plazo_meses))::date);
      v_n_ret := v_n_ret + 1;
    END IF;
  END LOOP;

  -- Chat y evidencias configurados como eliminar_inmediato: se borran ahora (las fotos, por API de Storage).
  IF EXISTS (SELECT 1 FROM public.politica_retencion_datos WHERE categoria = 'chat_mensajes' AND accion = 'eliminar_inmediato') THEN
    DELETE FROM public.mensajes_viaje WHERE remitente_id = u.id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.politica_retencion_datos WHERE categoria = 'evidencias_viaje' AND accion = 'eliminar_inmediato') THEN
    SELECT coalesce(jsonb_agg(foto_url), '[]'::jsonb) INTO v_archivos
      FROM public.viaje_evidencias WHERE usuario_id = u.id AND foto_url IS NOT NULL;
    DELETE FROM public.viaje_evidencias WHERE usuario_id = u.id;
    GET DIAGNOSTICS v_n_evid = ROW_COUNT;
  END IF;

  -- ── Archivos de documentación y vehículos (se devuelven para borrarlos con la API de Storage) ──
  SELECT v_archivos || coalesce(jsonb_agg(DISTINCT x.url), '[]'::jsonb) INTO v_archivos
    FROM (
      SELECT url FROM public.documentacion_chofer WHERE chofer_id = u.id AND url IS NOT NULL
      UNION SELECT cedula_verde_url  FROM public.vehiculos WHERE chofer_id = u.id AND cedula_verde_url  IS NOT NULL
      UNION SELECT seguro_url        FROM public.vehiculos WHERE chofer_id = u.id AND seguro_url        IS NOT NULL
      UNION SELECT vtv_rto_url       FROM public.vehiculos WHERE chofer_id = u.id AND vtv_rto_url       IS NOT NULL
      UNION SELECT foto_vehiculo_url FROM public.vehiculos WHERE chofer_id = u.id AND foto_vehiculo_url IS NOT NULL
      -- Altas viejas guardaban URLs de documentos en columnas de usuarios.
      UNION SELECT unnest(ARRAY[u.licencia, u.antecedentes, u.seguro_vehiculo, u.seguro_carga, u.vtv_rto, u.cnrt_ruta])
    ) x(url)
   WHERE x.url ~* '^https?://';

  DELETE FROM public.documentacion_chofer WHERE chofer_id = u.id;
  GET DIAGNOSTICS v_n_docs = ROW_COUNT;

  IF to_regclass('public.chofer_contexto') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.chofer_contexto WHERE usuario_id = $1' USING u.id;
  END IF;
  IF to_regclass('public.flota_habilitaciones') IS NOT NULL THEN
    EXECUTE 'UPDATE public.flota_habilitaciones SET hasta = now() WHERE chofer_id = $1 AND hasta IS NULL AND desde < now()' USING u.id;
  END IF;

  UPDATE public.usuarios SET vehiculo_activo_id = NULL WHERE id = u.id;
  DELETE FROM public.vehiculos WHERE chofer_id = u.id;
  GET DIAGNOSTICS v_n_veh = ROW_COUNT;

  UPDATE public.cargas
     SET lat = NULL, lng = NULL, velocidad = NULL, velocidad_kmh = NULL, gps_actualizado = NULL, ultima_senal_at = NULL
   WHERE chofer_id = u.id::text
     AND (lat IS NOT NULL OR lng IS NOT NULL OR velocidad IS NOT NULL OR velocidad_kmh IS NOT NULL
          OR gps_actualizado IS NOT NULL OR ultima_senal_at IS NOT NULL);
  GET DIAGNOSTICS v_n_gps = ROW_COUNT;

  UPDATE public.mensajes_viaje SET remitente_nombre = 'Usuario eliminado' WHERE remitente_id = u.id;
  GET DIAGNOSTICS v_n_msg = ROW_COUNT;

  -- ── Módulo de empresas (solo si sus tablas existen) ──
  IF to_regclass('public.empresa_miembros') IS NOT NULL THEN
    EXECUTE 'UPDATE public.empresa_miembros SET estado = ''desvinculado'', baja_at = coalesce(baja_at, now())
              WHERE usuario_id = $1 AND estado <> ''desvinculado''' USING u.id;
  END IF;
  IF to_regclass('public.empresa_invitaciones') IS NOT NULL THEN
    EXECUTE 'UPDATE public.empresa_invitaciones
                SET email = $2, dni = NULL,
                    estado = CASE WHEN estado = ''pendiente'' THEN ''revocada'' ELSE estado END
              WHERE aceptada_por = $1
                 OR ($3::text IS NOT NULL AND lower(email) = lower($3))
                 OR ($4::text IS NOT NULL AND dni = $4)'
      USING u.id, v_email_anon, u.email, u.dni;
  END IF;
  IF to_regclass('public.empresas') IS NOT NULL AND u.email IS NOT NULL THEN
    EXECUTE 'UPDATE public.empresas SET contacto_nombre = NULL, contacto_telefono = NULL, contacto_email = NULL
              WHERE lower(contacto_email) = lower($1)' USING u.email;
  END IF;

  -- ── Anonimización de la cuenta (la fila queda: viajes y pagos no pierden su referencia) ──
  UPDATE public.usuarios SET
    nombre = 'Usuario eliminado', email = v_email_anon, password = NULL,
    telefono = NULL, cuit = NULL, contacto = NULL, direccion = NULL, deposito = NULL, dni = NULL, cuit_cuil = NULL,
    licencia = NULL, cnrt_ruta = NULL, antecedentes = NULL, patente = NULL, vehiculo = NULL, capacidad_carga = NULL,
    seguro_vehiculo = NULL, seguro_carga = NULL, vtv_rto = NULL, metodo_cobro = NULL, alias_cbu_cvu = NULL,
    titular_cuenta = NULL, banco_billetera = NULL, zona_operativa = NULL, bateria_nivel = NULL, bateria_cargando = NULL,
    ultima_senal_at = NULL, categoria_legal = NULL, tipo_vehiculo = NULL, tipo_carroceria = NULL,
    navegador_preferido = NULL, vehiculo_activo_id = NULL,
    online = false, eliminado = true, anonimizado_at = now()
  WHERE id = u.id;

  v_resumen := jsonb_build_object(
    'documentos_borrados', v_n_docs, 'vehiculos_borrados', v_n_veh, 'cargas_gps_borrado', v_n_gps,
    'mensajes_remitente_anonimizado', v_n_msg, 'evidencias_borradas', v_n_evid, 'retenciones', v_n_ret,
    'archivos_a_borrar', jsonb_array_length(v_archivos), 'ejecutada_por', p_actor);

  IF to_regclass('public.auditoria_operaciones') IS NOT NULL THEN
    EXECUTE 'INSERT INTO public.auditoria_operaciones (usuario_id, rol, accion, recurso, estado_cuenta, fuente_sesion, detalle)
             VALUES ($1, $2, ''cuenta_eliminada'', $3, ''anonimizado'', ''admin'', $4)'
      USING u.id, u.rol, 'solicitud_eliminacion:' || s.id, v_resumen;
  END IF;

  UPDATE public.solicitudes_eliminacion_cuenta SET
    estado = 'ejecutada', ejecutada_at = now(), cerrada_at = now(), resuelta_por = p_actor,
    bloqueos = '[]'::jsonb, bloqueos_evaluados_at = now(), resumen_ejecucion = v_resumen,
    archivos_pendientes = v_archivos, updated_at = now()
  WHERE id = s.id;

  RETURN jsonb_build_object('ok', true, 'usuario_id', u.id, 'archivos', v_archivos, 'resumen', v_resumen);
END
$fn$;

-- ── 4. Purga al vencer cada plazo ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.purgar_retenciones_vencidas(p_hoy date DEFAULT current_date)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  r record;
  v_accion text;
  v_fotos jsonb;
  v_purgadas integer := 0;
  v_revision integer := 0;
  v_suspendidas integer := 0;
  v_intentos integer := 0;
  v_dias integer;
BEGIN
  FOR r IN
    SELECT rb.id, rb.solicitud_id, rb.usuario_id, rb.categoria, s.reclamo_abierto
      FROM public.retenciones_baja rb
      JOIN public.solicitudes_eliminacion_cuenta s ON s.id = rb.solicitud_id
     WHERE rb.estado = 'vigente' AND rb.conservar_hasta < p_hoy
     ORDER BY rb.id
     FOR UPDATE OF rb
  LOOP
    IF r.reclamo_abierto THEN
      v_suspendidas := v_suspendidas + 1;   -- excepción por reclamo abierto: no se purga
      CONTINUE;
    END IF;
    SELECT accion INTO v_accion FROM public.politica_retencion_datos WHERE categoria = r.categoria;
    IF v_accion = 'conservar_revision' THEN
      UPDATE public.retenciones_baja SET estado = 'requiere_revision_manual' WHERE id = r.id;
      v_revision := v_revision + 1;
      CONTINUE;
    END IF;
    IF r.categoria = 'chat_mensajes' THEN
      DELETE FROM public.mensajes_viaje WHERE remitente_id = r.usuario_id;
    ELSIF r.categoria = 'evidencias_viaje' THEN
      SELECT coalesce(jsonb_agg(foto_url), '[]'::jsonb) INTO v_fotos
        FROM public.viaje_evidencias WHERE usuario_id = r.usuario_id AND foto_url IS NOT NULL;
      DELETE FROM public.viaje_evidencias WHERE usuario_id = r.usuario_id;
      UPDATE public.solicitudes_eliminacion_cuenta
         SET archivos_pendientes = archivos_pendientes || v_fotos, updated_at = now()
       WHERE id = r.solicitud_id;
    END IF;
    UPDATE public.retenciones_baja SET datos = NULL, estado = 'purgada', purgada_at = now() WHERE id = r.id;
    v_purgadas := v_purgadas + 1;
  END LOOP;

  SELECT intentos_conservar_dias INTO v_dias FROM public.configuracion_eliminacion WHERE id = 1;
  DELETE FROM public.intentos_eliminacion_web WHERE created_at < now() - make_interval(days => coalesce(v_dias, 30));
  GET DIAGNOSTICS v_intentos = ROW_COUNT;

  RETURN jsonb_build_object('purgadas', v_purgadas, 'revision_manual', v_revision,
                            'suspendidas_por_reclamo', v_suspendidas, 'intentos_web_borrados', v_intentos);
END
$fn$;

-- ── 5. Permisos ──────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.eliminacion_evaluar_bloqueos(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ejecutar_eliminacion_cuenta(bigint, uuid)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purgar_retenciones_vencidas(date)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.impedir_operacion_nueva_con_baja()         FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eliminacion_evaluar_bloqueos(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.ejecutar_eliminacion_cuenta(bigint, uuid)  TO service_role;
GRANT EXECUTE ON FUNCTION public.purgar_retenciones_vencidas(date)          TO service_role;

-- ── 6. Verificación ──────────────────────────────────────────────────────────────────────────────────────────────────
DO $verificacion$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.eliminacion_evaluar_bloqueos(uuid, bigint)', 'public.ejecutar_eliminacion_cuenta(bigint, uuid)',
                           'public.purgar_retenciones_vencidas(date)', 'public.impedir_operacion_nueva_con_baja()'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'E2 REVERTIDO: la clave pública puede ejecutar %.', f;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_baja_impide_publicar' AND tgrelid = 'public.cargas'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_baja_impide_asignar' AND tgrelid = 'public.cargas'::regclass) THEN
    RAISE EXCEPTION 'E2 REVERTIDO: faltan los triggers de cargas.';
  END IF;
  IF to_regclass('public.solicitudes_eliminacion_cuenta') IS NULL THEN
    RAISE EXCEPTION 'E2 REVERTIDO: falta E1 (20261203_eliminacion_cuentas_modelo.sql).';
  END IF;
  RAISE NOTICE 'E2 OK: funciones y triggers de eliminación de cuentas creados, solo service_role.';
END
$verificacion$;

COMMIT;

-- ═══════════════════ M1 · 20261204_moderacion_chat.sql ═══════════════════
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

-- FIN DEL LOTE PRODUCCION 1: si llegaste acá sin errores, se aplicaron 5 migraciones.
SELECT 'LOTE PRODUCCION 1 OK: S5 E1 E2 M1 L1 aplicadas' AS resultado;
