-- Módulo de empresas · FASE 1 — Modelo de datos (solo estructura; no crea ni modifica filas existentes).
-- Diseño: docs/empresas/FASE1-MODELO.md · Rollback: supabase/rollbacks/20261009_modulo_empresas_modelo.rollback.sql
--
-- Tres modalidades: dador de cargas (particular o empresa), empresa transportista y chofer independiente.
-- Compatibilidad (todo lo existente sigue igual):
--   · usuarios: NO se toca (ni columnas ni restricciones). Los permisos de empresa viven en empresa_miembros.
--   · cargas: solo columnas NUEVAS y opcionales. NULL = particular / independiente = todas las cargas actuales.
--     chofer_id sigue siendo quien conduce (GPS, evidencias, chat y Vuelta a Casa no cambian).
--   · vehiculos: columnas nuevas; chofer_id deja de ser NOT NULL para admitir vehículos de empresa, reemplazado por
--     un CHECK más estricto (exactamente un dueño) que TODAS las filas actuales cumplen. La FK
--     vehiculos_chofer_id_fkey (ON DELETE CASCADE) NO se toca: los vehículos de empresa tienen chofer_id NULL y
--     por lo tanto nunca los alcanza ese borrado en cascada.
--   · Índices contra viajes simultáneos: solo sobre columnas nuevas (hoy todas NULL) → no afectan a ningún viaje
--     actual ni a ningún flujo existente. NO se agrega un límite general "un viaje activo por chofer": por decisión de
--     negocio se permiten varias cargas asignadas sin incompatibilidades operativas; los controles de concurrencia,
--     vehículo, horarios y estados se diseñan antes de la fase 6 (ver FASE1-MODELO.md §4).
-- PENDIENTE BLOQUEANTE antes de habilitar el módulo: cerrar la lectura anónima de vehículos empresariales
-- (policy vehiculos_select_anon). Ver FASE1-MODELO.md §7.
-- Seguridad: todas las tablas nuevas con RLS activo, SIN policies y sin permisos para anon/authenticated (solo el
-- backend con service_role). Documentos en un bucket PRIVADO sin policies (solo URLs firmadas desde el servidor).
--
-- Idempotente (IF NOT EXISTS / verificación previa). Una sola transacción: si algo falla, no queda nada aplicado.
-- ORDEN: aplicar primero en STAGING (docs/empresas/FASE1-MODELO.md §6).

BEGIN;

-- ── Guarda: estado previo esperado y conteos para verificar que no se pierde ni cambia nada ─────────────────────────
DO $guarda$
BEGIN
  IF to_regclass('public.usuarios') IS NULL OR to_regclass('public.cargas') IS NULL OR to_regclass('public.vehiculos') IS NULL THEN
    RAISE EXCEPTION 'FASE1 ABORTADA: faltan tablas base (usuarios, cargas, vehiculos).';
  END IF;
  IF (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.cargas'::regclass AND attname = 'id') <> 'bigint'
     OR (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.vehiculos'::regclass AND attname = 'id') <> 'bigint'
     OR (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.usuarios'::regclass AND attname = 'id') <> 'uuid' THEN
    RAISE EXCEPTION 'FASE1 ABORTADA: los tipos de cargas.id / vehiculos.id / usuarios.id no son los esperados (bigint/bigint/uuid).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehiculos_chofer_id_fkey' AND conrelid = 'public.vehiculos'::regclass) THEN
    RAISE EXCEPTION 'FASE1 ABORTADA: no existe vehiculos_chofer_id_fkey (el esquema no coincide con el de producción).';
  END IF;
  IF to_regprocedure('public.set_updated_at()') IS NULL THEN
    RAISE EXCEPTION 'FASE1 ABORTADA: falta la función public.set_updated_at().';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'documentacion-empresas' AND public) THEN
    RAISE EXCEPTION 'FASE1 ABORTADA: ya existe un bucket documentacion-empresas PÚBLICO. No se modificó nada.';
  END IF;

  CREATE TEMP TABLE fase1_conteos ON COMMIT DROP AS
    SELECT (SELECT count(*) FROM public.usuarios)  AS usuarios,
           (SELECT count(*) FROM public.vehiculos) AS vehiculos,
           (SELECT count(*) FROM public.cargas)    AS cargas;
END
$guarda$;

-- ── 1. empresas ─────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.empresas (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo                 text        NOT NULL CHECK (tipo IN ('dadora', 'transportista')),
  cuit                 text        NOT NULL CHECK (cuit ~ '^[0-9]{11}$'),
  razon_social         text        NOT NULL CHECK (length(btrim(razon_social)) BETWEEN 2 AND 200),
  nombre_fantasia      text        NULL,
  direccion_fiscal     text        NULL,
  contacto_nombre      text        NULL,
  contacto_telefono    text        NULL,
  contacto_email       text        NULL,
  estado_verificacion  text        NOT NULL DEFAULT 'pendiente'
                                   CHECK (estado_verificacion IN ('pendiente', 'aprobada', 'rechazada', 'suspendida')),
  motivo_verificacion  text        NULL,
  verificada_por       uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  verificada_at        timestamptz NULL,
  -- Quién puede aceptar cargas para una transportista (para dadoras no se usa).
  politica_aceptacion  text        NOT NULL DEFAULT 'ambos' CHECK (politica_aceptacion IN ('chofer', 'despachante', 'ambos')),
  creada_por           uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- El mismo CUIT puede ser a la vez dador y transportista (dos registros, uno por tipo).
  CONSTRAINT empresas_cuit_tipo_unico UNIQUE (cuit, tipo)
);

-- ── 2. empresa_miembros: una fila por (empresa, usuario), con VARIOS roles; un chofer puede estar en varias empresas ─
CREATE TABLE IF NOT EXISTS public.empresa_miembros (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  usuario_id    uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  roles         text[]      NOT NULL CHECK (cardinality(roles) >= 1
                                            AND roles <@ ARRAY['titular', 'administrador', 'despachante', 'chofer']::text[]),
  estado        text        NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'suspendido', 'desvinculado')),
  alta_at       timestamptz NOT NULL DEFAULT now(),
  baja_at       timestamptz NULL,
  invitado_por  uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT empresa_miembros_empresa_usuario_unico UNIQUE (empresa_id, usuario_id),
  CONSTRAINT empresa_miembros_baja_coherente CHECK (estado <> 'desvinculado' OR baja_at IS NOT NULL)
);
-- Un único titular ACTIVO por empresa. (No hay límite de empresas por usuario: decisión de negocio.)
CREATE UNIQUE INDEX IF NOT EXISTS empresa_miembros_un_titular_activo
  ON public.empresa_miembros (empresa_id) WHERE estado = 'activo' AND 'titular' = ANY (roles);
CREATE INDEX IF NOT EXISTS empresa_miembros_usuario_idx ON public.empresa_miembros (usuario_id);

-- ── 3. empresa_invitaciones (el token se guarda SOLO como hash SHA-256) ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.empresa_invitaciones (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  email         text        NULL,
  dni           text        NULL,
  roles         text[]      NOT NULL CHECK (cardinality(roles) >= 1
                                            AND roles <@ ARRAY['administrador', 'despachante', 'chofer']::text[]),
  token_hash    text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  estado        text        NOT NULL DEFAULT 'pendiente'
                            CHECK (estado IN ('pendiente', 'aceptada', 'rechazada', 'vencida', 'revocada')),
  expira_at     timestamptz NOT NULL,
  invitado_por  uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  aceptada_por  uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  aceptada_at   timestamptz NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT empresa_invitaciones_destinatario CHECK (email IS NOT NULL OR dni IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS empresa_invitaciones_empresa_idx ON public.empresa_invitaciones (empresa_id);

-- ── 4. empresa_depositos (puntos de carga del dador; solo texto: sin coordenadas de Google guardadas) ───────────────────
CREATE TABLE IF NOT EXISTS public.empresa_depositos (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id  uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  nombre      text        NOT NULL CHECK (length(btrim(nombre)) BETWEEN 1 AND 120),
  direccion   text        NOT NULL CHECK (length(btrim(direccion)) BETWEEN 3 AND 300),
  activo      boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS empresa_depositos_empresa_idx ON public.empresa_depositos (empresa_id);

-- ── 5. documentacion_empresa (ruta dentro del bucket PRIVADO, nunca una URL pública) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.documentacion_empresa (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id         uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  tipo               text        NOT NULL CHECK (tipo ~ '^[a-z0-9_]{2,60}$'),
  ruta_archivo       text        NOT NULL CHECK (ruta_archivo !~* '^https?://' AND length(ruta_archivo) BETWEEN 3 AND 500),
  vencimiento        date        NULL,
  estado_validacion  text        NOT NULL DEFAULT 'pendiente' CHECK (estado_validacion IN ('pendiente', 'aprobado', 'rechazado')),
  motivo_rechazo     text        NULL,
  validado_por       uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  validado_at        timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT documentacion_empresa_tipo_unico UNIQUE (empresa_id, tipo)
);

-- ── 6. vehiculos: dueño chofer O empresa (exactamente uno) ─────────────────────────────────────────────────────────
ALTER TABLE public.vehiculos
  ADD COLUMN IF NOT EXISTS empresa_id     uuid NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS disponibilidad text NOT NULL DEFAULT 'disponible';
DO $vehiculos$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehiculos_disponibilidad_check' AND conrelid = 'public.vehiculos'::regclass) THEN
    ALTER TABLE public.vehiculos ADD CONSTRAINT vehiculos_disponibilidad_check
      CHECK (disponibilidad IN ('disponible', 'mantenimiento', 'fuera_de_servicio'));
  END IF;
END
$vehiculos$;
-- Justificación: un vehículo de empresa no tiene chofer dueño. Todas las filas actuales tienen chofer_id y no tienen
-- empresa_id, así que cumplen el CHECK de abajo, que es más estricto que el NOT NULL que reemplaza.
ALTER TABLE public.vehiculos ALTER COLUMN chofer_id DROP NOT NULL;
DO $dueno$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehiculos_un_solo_dueno' AND conrelid = 'public.vehiculos'::regclass) THEN
    ALTER TABLE public.vehiculos ADD CONSTRAINT vehiculos_un_solo_dueno
      CHECK ((chofer_id IS NOT NULL) <> (empresa_id IS NOT NULL)) NOT VALID;
  END IF;
END
$dueno$;
ALTER TABLE public.vehiculos VALIDATE CONSTRAINT vehiculos_un_solo_dueno;
CREATE INDEX IF NOT EXISTS vehiculos_empresa_idx ON public.vehiculos (empresa_id) WHERE empresa_id IS NOT NULL;

-- ── 7. flota_habilitaciones: qué chofer puede manejar qué vehículo de la empresa ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.flota_habilitaciones (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  chofer_id     uuid        NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  vehiculo_id   bigint      NOT NULL REFERENCES public.vehiculos(id) ON DELETE CASCADE,
  desde         timestamptz NOT NULL DEFAULT now(),
  hasta         timestamptz NULL,
  otorgada_por  uuid        NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flota_habilitaciones_vigencia CHECK (hasta IS NULL OR hasta > desde)
);
CREATE UNIQUE INDEX IF NOT EXISTS flota_habilitaciones_vigente_unica
  ON public.flota_habilitaciones (empresa_id, chofer_id, vehiculo_id) WHERE hasta IS NULL;
CREATE INDEX IF NOT EXISTS flota_habilitaciones_chofer_idx ON public.flota_habilitaciones (chofer_id);

-- ── 8. chofer_contexto: "operando como" (sin fila = independiente con su vehiculo_activo_id, como hoy) ────────────────
CREATE TABLE IF NOT EXISTS public.chofer_contexto (
  usuario_id   uuid        PRIMARY KEY REFERENCES public.usuarios(id) ON DELETE CASCADE,
  empresa_id   uuid        NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  vehiculo_id  bigint      NULL REFERENCES public.vehiculos(id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- En modo independiente el vehículo sigue siendo usuarios.vehiculo_activo_id (sin cambios).
  CONSTRAINT chofer_contexto_vehiculo_solo_empresa CHECK (empresa_id IS NOT NULL OR vehiculo_id IS NULL)
);

-- ── 9. cargas: titular del servicio, vehículo usado y forma de asignación (todo opcional) ─────────────────────────────
ALTER TABLE public.cargas
  ADD COLUMN IF NOT EXISTS empresa_cliente_id        uuid   NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS empresa_transportista_id  uuid   NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS vehiculo_id               bigint NULL REFERENCES public.vehiculos(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS aceptada_por              uuid   NULL,
  ADD COLUMN IF NOT EXISTS modo_asignacion           text   NULL;
DO $cargas$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cargas_modo_asignacion_check' AND conrelid = 'public.cargas'::regclass) THEN
    ALTER TABLE public.cargas ADD CONSTRAINT cargas_modo_asignacion_check
      CHECK (modo_asignacion IS NULL OR modo_asignacion IN ('chofer', 'despacho'));
  END IF;
END
$cargas$;
CREATE INDEX IF NOT EXISTS cargas_empresa_cliente_idx       ON public.cargas (empresa_cliente_id)       WHERE empresa_cliente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cargas_empresa_transportista_idx ON public.cargas (empresa_transportista_id) WHERE empresa_transportista_id IS NOT NULL;

-- Viajes simultáneos. Estados ACTIVOS = los de la máquina de estados real (app/api/cargas/estado/route.ts) entre la
-- aceptación y la finalización; coinciden con ESTADOS_ACTIVOS de app/api/cargas/activa/route.ts.
-- (a) Un vehículo no puede estar en dos viajes activos.
CREATE UNIQUE INDEX IF NOT EXISTS cargas_un_viaje_activo_por_vehiculo
  ON public.cargas (vehiculo_id)
  WHERE vehiculo_id IS NOT NULL
    AND estado IN ('Chofer asignado', 'En camino', 'Carga retirada', 'En ruta', 'Descarga completada');
-- (b) Un chofer no puede estar en dos viajes EMPRESARIALES activos a la vez (de la misma o de distintas empresas).
--     Los viajes independientes NO entran: hoy la app permite que un chofer independiente tome más de uno.
CREATE UNIQUE INDEX IF NOT EXISTS cargas_un_viaje_empresa_activo_por_chofer
  ON public.cargas (chofer_id)
  WHERE empresa_transportista_id IS NOT NULL AND chofer_id IS NOT NULL
    AND estado IN ('Chofer asignado', 'En camino', 'Carga retirada', 'En ruta', 'Descarga completada');

-- ── 10. viaje_asignaciones: historial que solo admite agregar filas ─────────────────────────────────────────────────
-- Sin FK a cargas/usuarios/vehiculos a propósito: es una foto histórica y el admin puede borrar cargas
-- (app/api/admin/cargas DELETE); una FK bloquearía ese borrado o borraría el historial.
CREATE TABLE IF NOT EXISTS public.viaje_asignaciones (
  id             bigint      GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  carga_id       bigint      NOT NULL,
  empresa_id     uuid        NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  chofer_id      uuid        NULL,
  vehiculo_id    bigint      NULL,
  patente        text        NULL,
  accion         text        NOT NULL CHECK (accion IN ('asignacion', 'reasignacion', 'liberacion', 'cancelacion')),
  motivo         text        NULL,
  realizado_por  uuid        NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS viaje_asignaciones_carga_idx   ON public.viaje_asignaciones (carga_id);
CREATE INDEX IF NOT EXISTS viaje_asignaciones_empresa_idx ON public.viaje_asignaciones (empresa_id) WHERE empresa_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevenir_cambio_viaje_asignacion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'viaje_asignaciones es append-only: no se puede % la fila id=% (carga_id=%). Registrar una fila nueva.',
    lower(TG_OP), OLD.id, OLD.carga_id;
END
$fn$;
DROP TRIGGER IF EXISTS trg_prevenir_cambio_viaje_asignacion ON public.viaje_asignaciones;
CREATE TRIGGER trg_prevenir_cambio_viaje_asignacion
  BEFORE UPDATE OR DELETE ON public.viaje_asignaciones
  FOR EACH ROW EXECUTE FUNCTION public.prevenir_cambio_viaje_asignacion();

-- ── 11. billetera_empresa: liquidación de viajes empresariales (idempotente por viaje) ─────────────────────────────────
-- Sin FK a cargas, igual que billetera_chofer (el admin puede borrar cargas).
CREATE TABLE IF NOT EXISTS public.billetera_empresa (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id  uuid        NOT NULL REFERENCES public.empresas(id) ON DELETE RESTRICT,
  viaje_id    bigint      NOT NULL UNIQUE,
  monto       numeric     NOT NULL CHECK (monto > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billetera_empresa_empresa_idx ON public.billetera_empresa (empresa_id);

-- ── 12. updated_at automático (reutiliza la función existente public.set_updated_at) ─────────────────────────────────
DROP TRIGGER IF EXISTS empresas_updated_at ON public.empresas;
CREATE TRIGGER empresas_updated_at BEFORE UPDATE ON public.empresas FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS empresa_miembros_updated_at ON public.empresa_miembros;
CREATE TRIGGER empresa_miembros_updated_at BEFORE UPDATE ON public.empresa_miembros FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS empresa_depositos_updated_at ON public.empresa_depositos;
CREATE TRIGGER empresa_depositos_updated_at BEFORE UPDATE ON public.empresa_depositos FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS documentacion_empresa_updated_at ON public.documentacion_empresa;
CREATE TRIGGER documentacion_empresa_updated_at BEFORE UPDATE ON public.documentacion_empresa FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS chofer_contexto_updated_at ON public.chofer_contexto;
CREATE TRIGGER chofer_contexto_updated_at BEFORE UPDATE ON public.chofer_contexto FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── 13. Seguridad de las tablas nuevas: RLS activo, SIN policies, sin permisos para anon/authenticated ───────────────
ALTER TABLE public.empresas              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_miembros      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_invitaciones  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresa_depositos     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documentacion_empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flota_habilitaciones  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chofer_contexto       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.viaje_asignaciones    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billetera_empresa     ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.empresas, public.empresa_miembros, public.empresa_invitaciones, public.empresa_depositos,
                    public.documentacion_empresa, public.flota_habilitaciones, public.chofer_contexto,
                    public.viaje_asignaciones, public.billetera_empresa
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.viaje_asignaciones_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevenir_cambio_viaje_asignacion() FROM PUBLIC, anon, authenticated;

-- ── 14. Bucket PRIVADO para documentación de empresas (sin policies: solo service_role / URLs firmadas) ──────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('documentacion-empresas', 'documentacion-empresas', false, 10485760,
        ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- ── Verificación final (misma transacción: si algo no cierra, se revierte TODO) ───────────────────────────────────────
DO $verificacion$
DECLARE
  t text;
  antes record;
  n integer;
BEGIN
  SELECT * INTO antes FROM fase1_conteos;
  IF (SELECT count(*) FROM public.usuarios) <> antes.usuarios
     OR (SELECT count(*) FROM public.vehiculos) <> antes.vehiculos
     OR (SELECT count(*) FROM public.cargas) <> antes.cargas THEN
    RAISE EXCEPTION 'FASE1 REVERTIDA: cambió la cantidad de usuarios/vehiculos/cargas.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cargas
              WHERE empresa_cliente_id IS NOT NULL OR empresa_transportista_id IS NOT NULL OR vehiculo_id IS NOT NULL
                 OR aceptada_por IS NOT NULL OR modo_asignacion IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.vehiculos WHERE empresa_id IS NOT NULL OR chofer_id IS NULL) THEN
    RAISE EXCEPTION 'FASE1 REVERTIDA: las filas existentes no quedaron como particulares/independientes.';
  END IF;

  FOREACH t IN ARRAY ARRAY['empresas', 'empresa_miembros', 'empresa_invitaciones', 'empresa_depositos', 'documentacion_empresa',
                           'flota_habilitaciones', 'chofer_contexto', 'viaje_asignaciones', 'billetera_empresa'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION 'FASE1 REVERTIDA: % sin RLS.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION 'FASE1 REVERTIDA: % tiene policies (debe tener cero).', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE') THEN
      RAISE EXCEPTION 'FASE1 REVERTIDA: anon/authenticated tienen permisos sobre %.', t;
    END IF;
  END LOOP;

  SELECT count(*) INTO n FROM storage.buckets WHERE id = 'documentacion-empresas' AND NOT public;
  IF n <> 1 THEN
    RAISE EXCEPTION 'FASE1 REVERTIDA: el bucket documentacion-empresas no quedó privado.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (coalesce(qual, '') LIKE '%documentacion-empresas%' OR coalesce(with_check, '') LIKE '%documentacion-empresas%')) THEN
    RAISE EXCEPTION 'FASE1 REVERTIDA: hay policies de storage que abren documentacion-empresas.';
  END IF;

  RAISE NOTICE 'FASE1 OK: modelo de empresas creado; % usuarios, % vehículos y % cargas intactos.', antes.usuarios, antes.vehiculos, antes.cargas;
END
$verificacion$;

COMMIT;
