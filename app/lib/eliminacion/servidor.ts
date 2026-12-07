/**
 * ELIMINACIÓN DE CUENTAS — lógica de servidor separada de los handlers (Next + Supabase real) para poder probarla con
 * node --test y un doble de base de datos. SOLO SERVIDOR.
 *
 * Canales:
 *   · app   → sesión FIRMADA (sesión estricta, x-user-id ignorado) + contraseña + confirmación expresa.
 *   · web   → formulario público: email + contraseña + confirmación; límite de intentos con claves HMAC; respuesta
 *             genérica (no revela si el email existe); campo trampa anti-bots.
 *   · email → el admin la registra (procedimiento manual) y la confirma solo con una nota de cómo verificó la identidad.
 *
 * Una solicitud CONFIRMADA impide operaciones nuevas (trigger en la base) sin cortar viajes activos. La ejecución
 * (anonimización irreversible) la dispara un admin y la hace la función SQL en una sola transacción; después se borran
 * y verifican los archivos de Storage.
 *
 * Logs: solo ids técnicos y códigos de error. Nunca email, contraseña, IP ni documentos.
 */
import { autorizarAdmin } from "../adminComisiones.ts";
import {
  accionPermitida, estadosDesde, describirBloqueos, fechaLimite, fechaArgentina, plazoVencido, normalizarEmail,
  numeroSolicitud, textoAcotado, CONFIRMACION_EJECUTAR, MENSAJE_WEB_NO_VERIFICADO, RE_UUID, ESTADOS_ABIERTOS,
  type AccionSolicitud,
} from "./reglas.ts";
import { verificarPassword, costoVerificacionFicticio, claveIntento } from "./credenciales.ts";
import { borrarArchivos, normalizarPendientes, type AlmacenBorrado } from "./archivos.ts";
import { EMAIL_PRIVACIDAD } from "./textos.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ClienteDb = { from: (tabla: string) => any; rpc: (fn: string, args?: Record<string, unknown>) => any };
export interface Respuesta { status: number; body: Record<string, unknown> }

const ok = (body: Record<string, unknown>, status = 200): Respuesta => ({ status, body: { ok: true, ...body } });
const falla = (status: number, error: string, extra: Record<string, unknown> = {}): Respuesta => ({ status, body: { error, ...extra } });

const NO_DISPONIBLE = falla(503, `La solicitud en línea no está disponible en este momento. Escribí a ${EMAIL_PRIVACIDAD} desde el email de tu cuenta.`, { procedimiento: "email" });

function esTablaInexistente(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return !!e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "42883" || e.code === "PGRST202"
    || /does not exist|Could not find the (table|function)/i.test(String(e.message ?? "")));
}

function log(contexto: string, detalle: string) {
  console.error(`[eliminacion/${contexto}] ${detalle}`);
}

// ── Configuración ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConfigEliminacion {
  plazoDiasHabiles: number;
  feriados: string[];
  maxFallidosCuenta: number;
  maxFallidosOrigen: number;
  ventanaMinutos: number;
}

export async function leerConfig(db: ClienteDb): Promise<ConfigEliminacion | null> {
  const { data, error } = await db.from("configuracion_eliminacion")
    .select("plazo_dias_habiles, feriados, web_max_fallidos_cuenta, web_max_fallidos_origen, web_ventana_minutos")
    .eq("id", 1).maybeSingle();
  if (error || !data) {
    if (error && !esTablaInexistente(error)) log("config", `error leyendo configuración: ${error.code ?? ""}`);
    return null;
  }
  return {
    plazoDiasHabiles: Number(data.plazo_dias_habiles) || 5,
    feriados: Array.isArray(data.feriados) ? data.feriados.map(String) : [],
    maxFallidosCuenta: Number(data.web_max_fallidos_cuenta) || 5,
    maxFallidosOrigen: Number(data.web_max_fallidos_origen) || 20,
    ventanaMinutos: Number(data.web_ventana_minutos) || 60,
  };
}

// ── Vista pública de una solicitud (sin datos personales) ───────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function vistaSolicitud(s: any, ahora = new Date()) {
  return {
    numero: numeroSolicitud(s.id),
    estado: s.estado,
    canal: s.canal,
    recibida_at: s.recibida_at,
    fecha_limite: s.fecha_limite,
    plazo_vencido: s.estado === "confirmada" && plazoVencido(s.fecha_limite, ahora),
    bloqueos: describirBloqueos(s.bloqueos),
    ejecutada_at: s.ejecutada_at ?? null,
    puede_cancelar: (ESTADOS_ABIERTOS as readonly string[]).includes(s.estado),
  };
}

async function solicitudAbierta(db: ClienteDb, usuarioId: string) {
  return db.from("solicitudes_eliminacion_cuenta").select("*")
    .eq("usuario_id", usuarioId).in("estado", [...ESTADOS_ABIERTOS]).maybeSingle();
}

async function evaluarYGuardarBloqueos(db: ClienteDb, solicitud: { id: number; usuario_id: string }) {
  const { data, error } = await db.rpc("eliminacion_evaluar_bloqueos", { p_usuario: solicitud.usuario_id, p_solicitud: solicitud.id });
  if (error || !Array.isArray(data)) {
    log("bloqueos", `no se pudieron evaluar (solicitud ${solicitud.id}): ${error?.code ?? "sin datos"}`);
    return null;
  }
  await db.from("solicitudes_eliminacion_cuenta")
    .update({ bloqueos: data, bloqueos_evaluados_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", solicitud.id);
  return data;
}

interface NuevaSolicitud {
  usuarioId: string;
  canal: "app" | "web" | "email_manual";
  verificacion: "sesion_y_password" | "password_web" | "manual_admin";
  estado: "confirmada" | "pendiente_verificacion";
  recibida: Date;
  nota?: string | null;
}

/** Crea la solicitud o devuelve la abierta (idempotente: un reintento nunca crea otra). */
async function crearSolicitud(db: ClienteDb, n: NuevaSolicitud, config: ConfigEliminacion): Promise<Respuesta> {
  const previa = await solicitudAbierta(db, n.usuarioId);
  if (previa.error) return esTablaInexistente(previa.error) ? NO_DISPONIBLE : falla(500, "Error interno");
  if (previa.data) return ok({ ya_existia: true, solicitud: vistaSolicitud(previa.data) });

  const ahora = new Date().toISOString();
  const fila = {
    usuario_id: n.usuarioId, canal: n.canal, verificacion: n.verificacion, estado: n.estado,
    recibida_at: n.recibida.toISOString(),
    confirmada_at: n.estado === "confirmada" ? ahora : null,
    fecha_limite: fechaLimite(n.recibida, config.plazoDiasHabiles, config.feriados),
    nota_verificacion: n.nota ?? null,
  };
  const ins = await db.from("solicitudes_eliminacion_cuenta").insert(fila).select("*").single();
  if (ins.error) {
    if (ins.error.code === "23505") {
      // Carrera: otro request creó la solicitud entre el chequeo y el insert → devolver esa.
      const otra = await solicitudAbierta(db, n.usuarioId);
      if (otra.data) return ok({ ya_existia: true, solicitud: vistaSolicitud(otra.data) });
    }
    if (esTablaInexistente(ins.error)) return NO_DISPONIBLE;
    log("crear", `insert falló: ${ins.error.code ?? ""}`);
    return falla(500, "Error interno");
  }
  const bloqueos = n.estado === "confirmada" ? await evaluarYGuardarBloqueos(db, ins.data) : null;
  return ok({ ya_existia: false, solicitud: vistaSolicitud({ ...ins.data, bloqueos: bloqueos ?? ins.data.bloqueos }) }, 201);
}

async function cuentaParaSolicitud(db: ClienteDb, filtro: { id?: string; email?: string }) {
  let q = db.from("usuarios").select("id, rol, email, password, eliminado, anonimizado_at");
  q = filtro.id ? q.eq("id", filtro.id) : q.eq("email", filtro.email);
  return q.maybeSingle();
}

async function contarFallidos(db: ClienteDb, columna: "clave_cuenta" | "clave_origen", clave: string, ventanaMin: number): Promise<number | null> {
  const desde = new Date(Date.now() - ventanaMin * 60_000).toISOString();
  const { count, error } = await db.from("intentos_eliminacion_web")
    .select("id", { count: "exact", head: true }).eq(columna, clave).eq("exito", false).gte("created_at", desde);
  if (error) return null; // sin poder contar no se atiende (falla cerrada)
  return typeof count === "number" ? count : 0;
}

async function registrarIntento(db: ClienteDb, claveCuenta: string, claveOrigen: string | null, exito: boolean) {
  const { error } = await db.from("intentos_eliminacion_web").insert({ clave_cuenta: claveCuenta, clave_origen: claveOrigen, exito });
  if (error) log("intentos", `no se pudo registrar el intento: ${error.code ?? ""}`);
}

// ── Canal app (sesión firmada) ───────────────────────────────────────────────────────────────────────────────────────

/**
 * La cookie de sesión es HMAC sin estado: tras la anonimización sigue siendo "válida" hasta vencer. Las rutas del titular
 * re-leen la cuenta para que una sesión de una cuenta ya anonimizada (o inexistente) no lea ni modifique nada (E-8).
 * Sin la columna de E1 (base sin migrar) nadie pudo ser anonimizado: se acepta.
 */
async function cuentaVigente(db: ClienteDb, userId: string): Promise<boolean> {
  const { data, error } = await db.from("usuarios").select("id, anonimizado_at").eq("id", userId).maybeSingle();
  if (error) return esTablaInexistente(error);
  return !!data && !data.anonimizado_at;
}

export async function estadoPropio(db: ClienteDb, userId: string): Promise<Respuesta> {
  if (!RE_UUID.test(userId)) return falla(401, "No autorizado");
  if (!(await cuentaVigente(db, userId))) return falla(401, "No autorizado");
  const { data, error } = await db.from("solicitudes_eliminacion_cuenta").select("*")
    .eq("usuario_id", userId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) return esTablaInexistente(error) ? ok({ disponible: false, solicitud: null }) : falla(500, "Error interno");
  return ok({ disponible: true, solicitud: data ? vistaSolicitud(data) : null });
}

export async function solicitarDesdeApp(db: ClienteDb, userId: string, body: unknown, secreto: string | undefined): Promise<Respuesta> {
  if (!RE_UUID.test(userId)) return falla(401, "No autorizado");
  if (!secreto || secreto.length < 32) return NO_DISPONIBLE;
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.confirmo !== true) return falla(400, "Tenés que confirmar expresamente que querés eliminar tu cuenta.");

  const config = await leerConfig(db);
  if (!config) return NO_DISPONIBLE;

  const claveUsuario = claveIntento(secreto, "usuario", userId);
  const fallidos = await contarFallidos(db, "clave_cuenta", claveUsuario, config.ventanaMinutos);
  if (fallidos === null) return NO_DISPONIBLE;
  if (fallidos >= config.maxFallidosCuenta) return falla(429, "Demasiados intentos. Probá de nuevo más tarde.");

  const { data: u, error } = await cuentaParaSolicitud(db, { id: userId });
  if (error) return falla(500, "Error interno");
  if (!u || u.anonimizado_at) return falla(401, "No autorizado");
  if (u.rol === "admin") return falla(403, "Las cuentas de administración se dan de baja por otro procedimiento.");

  const valida = await verificarPassword(u.password, b.password);
  await registrarIntento(db, claveUsuario, null, valida);
  if (!valida) return falla(401, "La contraseña no es correcta.");

  return crearSolicitud(db, { usuarioId: userId, canal: "app", verificacion: "sesion_y_password", estado: "confirmada", recibida: new Date() }, config);
}

export async function cancelarPropia(db: ClienteDb, userId: string): Promise<Respuesta> {
  if (!RE_UUID.test(userId)) return falla(401, "No autorizado");
  if (!(await cuentaVigente(db, userId))) return falla(401, "No autorizado");
  const { data, error } = await db.from("solicitudes_eliminacion_cuenta")
    .update({ estado: "cancelada", cerrada_at: new Date().toISOString(), motivo_cierre: "Cancelada por el titular", updated_at: new Date().toISOString() })
    .eq("usuario_id", userId).in("estado", estadosDesde("cancelar")).select("*");
  if (error) return esTablaInexistente(error) ? NO_DISPONIBLE : falla(500, "Error interno");
  if (!Array.isArray(data) || data.length === 0) return falla(409, "No hay una solicitud abierta para cancelar.");
  return ok({ solicitud: vistaSolicitud(data[0]) });
}

// ── Canal web (formulario público) ───────────────────────────────────────────────────────────────────────────────────

export async function solicitarDesdeWeb(db: ClienteDb, body: unknown, ip: string | null, secreto: string | undefined): Promise<Respuesta> {
  if (!secreto || secreto.length < 32) return NO_DISPONIBLE;
  const b = (body ?? {}) as Record<string, unknown>;
  // Campo trampa: un humano no lo ve ni lo completa. Respuesta indistinguible, sin efectos.
  if (typeof b.sitio_web === "string" && b.sitio_web.trim() !== "") {
    await costoVerificacionFicticio();
    return falla(401, MENSAJE_WEB_NO_VERIFICADO);
  }
  if (b.confirmo !== true) return falla(400, "Tenés que confirmar expresamente que querés eliminar tu cuenta.");
  const email = normalizarEmail(b.email);
  if (!email || typeof b.password !== "string" || !b.password) return falla(400, "Completá el email y la contraseña de tu cuenta.");

  const config = await leerConfig(db);
  if (!config) return NO_DISPONIBLE;

  const claveCuenta = claveIntento(secreto, "cuenta", email);
  const claveOrigen = ip ? claveIntento(secreto, "origen", ip) : null;
  const fallidosCuenta = await contarFallidos(db, "clave_cuenta", claveCuenta, config.ventanaMinutos);
  const fallidosOrigen = claveOrigen ? await contarFallidos(db, "clave_origen", claveOrigen, config.ventanaMinutos) : 0;
  if (fallidosCuenta === null || fallidosOrigen === null) return NO_DISPONIBLE;
  if (fallidosCuenta >= config.maxFallidosCuenta || fallidosOrigen >= config.maxFallidosOrigen) {
    return falla(429, "Demasiados intentos. Probá de nuevo más tarde o usá el procedimiento por correo electrónico.");
  }

  const { data: u, error } = await cuentaParaSolicitud(db, { email });
  if (error) return falla(500, "Error interno");
  const valida = u && !u.anonimizado_at ? await verificarPassword(u.password, b.password) : (await costoVerificacionFicticio(), false);
  await registrarIntento(db, claveCuenta, claveOrigen, !!valida);
  if (!u || !valida) return falla(401, MENSAJE_WEB_NO_VERIFICADO);
  if (u.rol === "admin") return falla(403, "Las cuentas de administración se dan de baja por otro procedimiento.");

  return crearSolicitud(db, { usuarioId: u.id, canal: "web", verificacion: "password_web", estado: "confirmada", recibida: new Date() }, config);
}

// ── Panel de administración ──────────────────────────────────────────────────────────────────────────────────────────

export async function listarAdmin(db: ClienteDb, adminId: string | null): Promise<Respuesta> {
  const rechazo = await autorizarAdmin(db, adminId);
  if (rechazo) return rechazo;
  const { data: solicitudes, error } = await db.from("solicitudes_eliminacion_cuenta").select("*")
    .order("created_at", { ascending: false }).limit(200);
  if (error) return esTablaInexistente(error) ? ok({ disponible: false, solicitudes: [] }) : falla(500, "Error interno");

  const ids = [...new Set((solicitudes ?? []).map((s: { usuario_id: string }) => s.usuario_id))];
  const usuarios = new Map<string, Record<string, unknown>>();
  if (ids.length) {
    const r = await db.from("usuarios").select("id, nombre, email, rol, eliminado, anonimizado_at").in("id", ids);
    for (const u of r.data ?? []) usuarios.set(String(u.id), u);
  }
  const [politica, config] = await Promise.all([
    db.from("politica_retencion_datos").select("*").order("categoria"),
    leerConfig(db),
  ]);
  const ahora = new Date();
  return ok({
    disponible: true,
    config,
    politica: politica.data ?? [],
    solicitudes: (solicitudes ?? []).map((s: Record<string, unknown>) => ({
      id: s.id,
      ...vistaSolicitud(s, ahora),
      usuario: usuarios.get(String(s.usuario_id)) ?? { id: s.usuario_id },
      verificacion: s.verificacion,
      nota_verificacion: s.nota_verificacion,
      conciliacion_confirmada: s.conciliacion_confirmada,
      reclamo_abierto: s.reclamo_abierto,
      reclamo_motivo: s.reclamo_motivo,
      excepciones: s.excepciones,
      motivo_cierre: s.motivo_cierre,
      resumen_ejecucion: s.resumen_ejecucion,
      archivos_pendientes: Array.isArray(s.archivos_pendientes) ? (s.archivos_pendientes as unknown[]).length : 0,
    })),
  });
}

/** Registro manual (solicitud recibida por correo electrónico). */
export async function registrarManual(db: ClienteDb, adminId: string | null, body: unknown): Promise<Respuesta> {
  const rechazo = await autorizarAdmin(db, adminId);
  if (rechazo) return rechazo;
  const b = (body ?? {}) as Record<string, unknown>;
  const email = normalizarEmail(b.email);
  if (!email) return falla(400, "Email de la cuenta inválido.");
  const fecha = typeof b.fecha_recepcion === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.fecha_recepcion) ? b.fecha_recepcion : null;
  if (!fecha) return falla(400, "Indicá la fecha de recepción del correo (AAAA-MM-DD).");
  // Mediodía de Argentina de esa fecha: el plazo se cuenta desde la recepción real, no desde la carga en el panel.
  const recibida = new Date(`${fecha}T15:00:00Z`);
  if (Number.isNaN(recibida.getTime()) || fecha > fechaArgentina(new Date())) return falla(400, "La fecha de recepción no puede ser futura.");
  const verificada = b.verificada === true;
  const nota = textoAcotado(b.nota, 1000);
  if (verificada && (!nota || nota.length < 10)) return falla(400, "Para registrarla como verificada, describí cómo se verificó la identidad (mínimo 10 caracteres).");

  const config = await leerConfig(db);
  if (!config) return NO_DISPONIBLE;
  const { data: u, error } = await cuentaParaSolicitud(db, { email });
  if (error) return falla(500, "Error interno");
  if (!u) return falla(404, "No hay ninguna cuenta con ese email.");
  if (u.anonimizado_at) return falla(409, "Esa cuenta ya fue anonimizada.");
  if (u.rol === "admin") return falla(403, "Las cuentas de administración se dan de baja por otro procedimiento.");
  return crearSolicitud(db, {
    usuarioId: u.id, canal: "email_manual", verificacion: "manual_admin",
    estado: verificada ? "confirmada" : "pendiente_verificacion", recibida, nota,
  }, config);
}

const CODIGOS_EXCEPCION = ["obligacion_legal", "obligacion_economica", "obligacion_contractual", "reclamo", "otro"];

export async function accionAdmin(
  db: ClienteDb, adminId: string | null, idTexto: string, body: unknown, almacen: AlmacenBorrado, base: string,
): Promise<Respuesta> {
  const rechazo = await autorizarAdmin(db, adminId);
  if (rechazo) return rechazo;
  const id = Number(idTexto);
  if (!Number.isSafeInteger(id) || id <= 0) return falla(400, "Solicitud inválida.");
  const b = (body ?? {}) as Record<string, unknown>;
  const accion = String(b.accion ?? "");

  const { data: s, error } = await db.from("solicitudes_eliminacion_cuenta").select("*").eq("id", id).maybeSingle();
  if (error) return esTablaInexistente(error) ? NO_DISPONIBLE : falla(500, "Error interno");
  if (!s) return falla(404, "Solicitud inexistente.");
  const ahora = new Date().toISOString();

  /** UPDATE condicionado al estado (y opcionalmente a updated_at): si otro admin cambió la solicitud, 409. */
  const actualizar = async (cambios: Record<string, unknown>, desde: string[], mismaVersion = false): Promise<Respuesta> => {
    let q = db.from("solicitudes_eliminacion_cuenta").update({ ...cambios, updated_at: ahora }).eq("id", id).in("estado", desde);
    if (mismaVersion) q = q.eq("updated_at", s.updated_at);
    const r = await q.select("*");
    if (r.error) { log("accion", `update falló (solicitud ${id}): ${r.error.code ?? ""}`); return falla(500, "Error interno"); }
    if (!Array.isArray(r.data) || r.data.length === 0) return falla(409, "La solicitud cambió mientras tanto. Recargá el panel.");
    return ok({ solicitud: { id, ...vistaSolicitud(r.data[0]) } });
  };

  switch (accion) {
    case "verificar": {
      if (!accionPermitida("verificar", s.estado)) return falla(409, `No se puede verificar una solicitud en estado ${s.estado}.`);
      const nota = textoAcotado(b.nota, 1000);
      if (!nota || nota.length < 10) return falla(400, "Describí cómo se verificó la identidad (mínimo 10 caracteres).");
      const r = await actualizar({ estado: "confirmada", confirmada_at: ahora, nota_verificacion: nota }, estadosDesde("verificar"));
      if (r.status === 200) await evaluarYGuardarBloqueos(db, s);
      return r;
    }
    case "rechazar":
    case "cancelar": {
      const acc = accion as AccionSolicitud;
      if (!accionPermitida(acc, s.estado)) return falla(409, `No se puede ${accion} una solicitud en estado ${s.estado}.`);
      const motivo = textoAcotado(b.motivo, 500);
      if (!motivo || motivo.length < 5) return falla(400, "Indicá el motivo.");
      return actualizar({ estado: accion === "rechazar" ? "rechazada" : "cancelada", motivo_cierre: motivo, cerrada_at: ahora, resuelta_por: adminId }, estadosDesde(acc));
    }
    case "confirmar_conciliacion": {
      if (!accionPermitida("confirmar_conciliacion", s.estado)) return falla(409, `No aplica en estado ${s.estado}.`);
      const nota = textoAcotado(b.nota, 500);
      if (!nota || nota.length < 10) return falla(400, "Describí la conciliación realizada (mínimo 10 caracteres).");
      const excepciones = [...(Array.isArray(s.excepciones) ? s.excepciones : []),
        { codigo: "conciliacion_confirmada", motivo: nota, registrada_por: adminId, at: ahora }];
      const r = await actualizar({ conciliacion_confirmada: true, conciliacion_por: adminId, conciliacion_at: ahora, excepciones },
        estadosDesde("confirmar_conciliacion"), true);
      if (r.status === 200 && s.estado === "confirmada") await evaluarYGuardarBloqueos(db, s);
      return r;
    }
    case "marcar_reclamo": {
      if (s.estado === "cancelada" || s.estado === "rechazada") return falla(409, "La solicitud está cerrada.");
      const abierto = b.abierto === true;
      const motivo = textoAcotado(b.motivo, 500);
      if (abierto && (!motivo || motivo.length < 5)) return falla(400, "Indicá el reclamo que justifica conservar los datos.");
      const r = await actualizar({ reclamo_abierto: abierto, reclamo_motivo: abierto ? motivo : null },
        ["pendiente_verificacion", "confirmada", "ejecutada"]);
      if (r.status === 200 && s.estado === "confirmada") await evaluarYGuardarBloqueos(db, s);
      return r;
    }
    case "registrar_excepcion": {
      if (!accionPermitida("registrar_excepcion", s.estado)) return falla(409, `No aplica en estado ${s.estado}.`);
      const codigo = String(b.codigo ?? "");
      if (!CODIGOS_EXCEPCION.includes(codigo)) return falla(400, "Tipo de excepción inválido.");
      const motivo = textoAcotado(b.motivo, 500);
      const baseLegal = textoAcotado(b.base_legal, 300);
      if (!motivo || motivo.length < 10 || !baseLegal) return falla(400, "La excepción necesita motivo (mínimo 10 caracteres) y fundamento.");
      const excepciones = [...(Array.isArray(s.excepciones) ? s.excepciones : []),
        { codigo, motivo, base_legal: baseLegal, registrada_por: adminId, at: ahora }];
      return actualizar({ excepciones }, estadosDesde("registrar_excepcion"), true);
    }
    case "reevaluar": {
      if (!accionPermitida("reevaluar", s.estado)) return falla(409, `No aplica en estado ${s.estado}.`);
      const bloqueos = await evaluarYGuardarBloqueos(db, s);
      if (!bloqueos) return falla(500, "No se pudieron evaluar los bloqueos.");
      return ok({ bloqueos: describirBloqueos(bloqueos) });
    }
    case "ejecutar": {
      if (b.confirmacion !== CONFIRMACION_EJECUTAR) return falla(400, `Para ejecutar escribí ${CONFIRMACION_EJECUTAR}. La anonimización es irreversible.`);
      if (s.estado !== "confirmada" && s.estado !== "ejecutada") return falla(409, `No se puede ejecutar una solicitud en estado ${s.estado}.`);
      const { data: r, error: e } = await db.rpc("ejecutar_eliminacion_cuenta", { p_solicitud: id, p_actor: adminId });
      if (e || !r) { log("ejecutar", `rpc falló (solicitud ${id}): ${e?.code ?? "sin datos"}`); return falla(500, "La ejecución falló. No se aplicó ningún cambio."); }
      if (!r.ok) {
        if (r.error === "bloqueos") return falla(409, "Hay bloqueos: no se ejecutó.", { bloqueos: describirBloqueos(r.bloqueos) });
        return falla(409, `No se ejecutó: ${String(r.error)}.`);
      }
      return completarArchivos(db, id, String(r.usuario_id), Array.isArray(r.archivos) ? r.archivos : [], almacen, base,
        { ...(r.resumen ?? {}), ...(r.ya_ejecutada ? { ya_ejecutada: true } : {}) });
    }
    case "reintentar_archivos": {
      if (s.estado !== "ejecutada") return falla(409, "Solo aplica a solicitudes ejecutadas.");
      return completarArchivos(db, id, String(s.usuario_id), Array.isArray(s.archivos_pendientes) ? s.archivos_pendientes : [], almacen, base, s.resumen_ejecucion ?? {});
    }
    default:
      return falla(400, "Acción inválida.");
  }
}

/** Borra y verifica archivos de una solicitud ejecutada y guarda lo que quede pendiente. */
async function completarArchivos(
  db: ClienteDb, id: number, usuarioId: string, referencias: unknown[], almacen: AlmacenBorrado, base: string,
  resumen: Record<string, unknown>,
): Promise<Respuesta> {
  const { referencias: refs } = normalizarPendientes(referencias, base);
  const resultado = await borrarArchivos(almacen, base, refs, usuarioId);
  const pendientes = [...resultado.pendientes, ...resultado.no_reconocidas];
  const previos = Number((resumen as { archivos_borrados?: number }).archivos_borrados ?? 0);
  const nuevoResumen = { ...resumen, archivos_borrados: previos + resultado.borrados, archivos_pendientes: pendientes.length,
    archivos_no_reconocidos: resultado.no_reconocidas.length };
  const { error } = await db.from("solicitudes_eliminacion_cuenta")
    .update({ archivos_pendientes: pendientes, resumen_ejecucion: nuevoResumen, updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", "ejecutada");
  if (error) log("archivos", `no se pudo guardar el resultado (solicitud ${id}): ${error.code ?? ""}`);
  return ok({ ejecutada: true, resumen: nuevoResumen });
}

/** Aplica los vencimientos de la política de retención y reintenta archivos pendientes. */
export async function procesarVencimientos(db: ClienteDb, adminId: string | null, almacen: AlmacenBorrado, base: string): Promise<Respuesta> {
  const rechazo = await autorizarAdmin(db, adminId);
  if (rechazo) return rechazo;
  const { data: purga, error } = await db.rpc("purgar_retenciones_vencidas", { p_hoy: fechaArgentina(new Date()) });
  if (error) return esTablaInexistente(error) ? NO_DISPONIBLE : falla(500, "La purga falló. No se aplicó ningún cambio.");
  const { data: conPendientes } = await db.from("solicitudes_eliminacion_cuenta")
    .select("id, usuario_id, archivos_pendientes, resumen_ejecucion").eq("estado", "ejecutada").neq("archivos_pendientes", "[]").limit(50);
  let reintentadas = 0;
  for (const s of conPendientes ?? []) {
    if (!Array.isArray(s.archivos_pendientes) || s.archivos_pendientes.length === 0) continue;
    await completarArchivos(db, Number(s.id), String(s.usuario_id), s.archivos_pendientes, almacen, base, s.resumen_ejecucion ?? {});
    reintentadas += 1;
  }
  return ok({ purga, solicitudes_con_archivos_reintentadas: reintentadas });
}
