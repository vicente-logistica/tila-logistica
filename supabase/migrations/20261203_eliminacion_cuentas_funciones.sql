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
