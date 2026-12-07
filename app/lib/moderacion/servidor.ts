/**
 * MODERACIÓN DEL CHAT ENTRE USUARIOS — política de contenido generado por usuarios (UGC) de Google Play:
 *   · denunciar un mensaje o al otro participante de un viaje (queda una copia del mensaje para el admin);
 *   · bloquear / desbloquear al otro participante: el bloqueado no puede escribir en el chat del viaje y quien bloquea deja
 *     de ver sus mensajes. Los viajes activos NO se cortan: estados, GPS y evidencias siguen y el soporte de TILA queda
 *     disponible (los admins no se pueden bloquear ni denunciar);
 *   · el admin revisa las denuncias y las resuelve (las sanciones sobre la cuenta usan la gestión de usuarios existente).
 *
 * SOLO SERVIDOR, sesión firmada. Lógica separada del handler para probarla con node --test y un doble de base de datos.
 * Logs: solo ids técnicos y códigos de error; nunca el texto de los mensajes.
 */
import { autorizarAdmin } from "../adminComisiones.ts";
import { motivoBloqueoCuenta } from "../estadoCuenta.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ClienteDb = { from: (tabla: string) => any };
export interface Respuesta { status: number; body: Record<string, unknown> }

export const MOTIVOS_DENUNCIA = ["acoso_o_amenazas", "lenguaje_ofensivo", "contenido_sexual", "discriminacion", "spam_o_fraude", "otro"] as const;
export type MotivoDenuncia = (typeof MOTIVOS_DENUNCIA)[number];
export const ESTADOS_REPORTE = ["pendiente", "resuelto_sin_accion", "resuelto_con_accion"] as const;
export const MENSAJE_CHAT_BLOQUEADO =
  "No podés enviar mensajes en este chat porque hay un bloqueo entre ustedes. Para coordinar el viaje escribí a Soporte TILA.";

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (body: Record<string, unknown> = {}, status = 200): Respuesta => ({ status, body: { ok: true, ...body } });
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });
const NO_DISPONIBLE = falla(503, "La moderación no está disponible en este momento. Escribí a Soporte TILA.");

function esTablaInexistente(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return !!e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|Could not find the table/i.test(String(e.message ?? "")));
}
function log(contexto: string, detalle: string) { console.error(`[moderacion/${contexto}] ${detalle}`); }
function texto(v: unknown, max: number): string | null {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

interface Carga { id: number; cliente_id: string | null; chofer_id: string | null }

/** El otro participante de un viaje (cliente ↔ transportista); null si el usuario no participa o no hay contraparte. */
export function contraparte(carga: Carga, userId: string): string | null {
  if (String(carga.cliente_id) === userId) return carga.chofer_id ? String(carga.chofer_id) : null;
  if (String(carga.chofer_id) === userId) return carga.cliente_id ? String(carga.cliente_id) : null;
  return null;
}

/** Usuario de la sesión habilitado para usar el chat (no bloqueado ni eliminado). */
async function usuarioActivo(db: ClienteDb, userId: string): Promise<{ id: string; rol: string } | Respuesta> {
  const { data: u, error } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).maybeSingle();
  if (error || !u) return falla(401, "No autorizado");
  const motivo = motivoBloqueoCuenta(u, "en_curso");
  if (motivo) return falla(403, motivo);
  return { id: String(u.id), rol: String(u.rol) };
}

async function cargaYContraparte(db: ClienteDb, userId: string, viajeId: unknown): Promise<{ carga: Carga; otro: string } | Respuesta> {
  const id = Number(viajeId);
  if (!Number.isSafeInteger(id) || id <= 0) return falla(400, "viaje_id inválido.");
  const { data: carga, error } = await db.from("cargas").select("id, cliente_id, chofer_id").eq("id", id).maybeSingle();
  if (error) { log("carga", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
  if (!carga) return falla(404, "Viaje no encontrado.");
  const otro = contraparte(carga, userId);
  if (!otro) return falla(403, "No participás de este viaje o todavía no hay otro participante.");
  return { carga, otro };
}

async function esAdmin(db: ClienteDb, userId: string): Promise<boolean> {
  const { data } = await db.from("usuarios").select("rol").eq("id", userId).maybeSingle();
  return data?.rol === "admin";
}

/** ¿Hay un bloqueo en cualquier dirección entre a y b? (para el envío de mensajes). Si la tabla no existe: no hay. */
export async function hayBloqueoEntre(db: ClienteDb, a: string, b: string): Promise<boolean> {
  const { data, error } = await db.from("bloqueos_usuarios").select("bloqueador_id, bloqueado_id").in("bloqueador_id", [a, b]).in("bloqueado_id", [a, b]);
  if (error) { if (!esTablaInexistente(error)) log("hay-bloqueo", `error ${error.code ?? "?"}`); return false; }
  return (data ?? []).some((f: { bloqueador_id: string; bloqueado_id: string }) =>
    (f.bloqueador_id === a && f.bloqueado_id === b) || (f.bloqueador_id === b && f.bloqueado_id === a));
}

/** Ids que el usuario bloqueó (para ocultar sus mensajes). Si la tabla no existe: ninguno. */
export async function bloqueadosPor(db: ClienteDb, userId: string): Promise<Set<string>> {
  const { data, error } = await db.from("bloqueos_usuarios").select("bloqueado_id").eq("bloqueador_id", userId);
  if (error) { if (!esTablaInexistente(error)) log("bloqueados", `error ${error.code ?? "?"}`); return new Set(); }
  return new Set((data ?? []).map((f: { bloqueado_id: string }) => String(f.bloqueado_id)));
}

/**
 * Para la ruta de envío del chat: mensaje de error si el remitente no puede escribir en el chat "viaje" por un bloqueo.
 * Los admins no se rigen por los bloqueos (soporte y supervisión).
 */
export async function motivoEnvioBloqueado(db: ClienteDb, usuario: { id: string; rol: string }, carga: Carga, tipoChat: string): Promise<string | null> {
  if (tipoChat !== "viaje" || usuario.rol === "admin") return null;
  const otro = contraparte(carga, String(usuario.id));
  if (!otro) return null;
  return (await hayBloqueoEntre(db, String(usuario.id), otro)) ? MENSAJE_CHAT_BLOQUEADO : null;
}

/** Filtra los mensajes del chat "viaje" que el lector no quiere ver (autores bloqueados por él). Admins ven todo. */
export function filtrarMensajesBloqueados<T extends { remitente_id?: string | null; tipo_chat?: string | null }>(
  mensajes: T[], bloqueados: Set<string>, lectorEsAdmin: boolean): T[] {
  if (lectorEsAdmin || bloqueados.size === 0) return mensajes;
  return mensajes.filter((m) => !(m.tipo_chat === "viaje" && bloqueados.has(String(m.remitente_id))));
}

// ─────────────────────────────── Usuario: estado, bloqueo, denuncia ───────────────────────────────

/** GET /api/chat/bloqueos?viaje_id= → { bloqueado_por_mi, me_bloqueo } respecto del otro participante. */
export async function estadoBloqueo(db: ClienteDb, userId: string, viajeId: unknown): Promise<Respuesta> {
  const u = await usuarioActivo(db, userId); if ("status" in u) return u;
  const c = await cargaYContraparte(db, userId, viajeId); if ("status" in c) return c;
  const { data, error } = await db.from("bloqueos_usuarios").select("bloqueador_id, bloqueado_id").in("bloqueador_id", [userId, c.otro]).in("bloqueado_id", [userId, c.otro]);
  if (error) { if (esTablaInexistente(error)) return NO_DISPONIBLE; log("estado", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
  const filas = (data ?? []) as { bloqueador_id: string; bloqueado_id: string }[];
  return ok({
    bloqueado_por_mi: filas.some((f) => f.bloqueador_id === userId && f.bloqueado_id === c.otro),
    me_bloqueo: filas.some((f) => f.bloqueador_id === c.otro && f.bloqueado_id === userId),
  });
}

/** POST (bloquear) / DELETE (desbloquear) /api/chat/bloqueos — body { viaje_id }. Idempotente. */
export async function cambiarBloqueo(db: ClienteDb, userId: string, body: unknown, bloquear: boolean): Promise<Respuesta> {
  const u = await usuarioActivo(db, userId); if ("status" in u) return u;
  const c = await cargaYContraparte(db, userId, (body as Record<string, unknown> | null)?.viaje_id); if ("status" in c) return c;
  if (await esAdmin(db, c.otro)) return falla(400, "No se puede bloquear al soporte de TILA.");
  if (bloquear) {
    const { error } = await db.from("bloqueos_usuarios").insert({ bloqueador_id: userId, bloqueado_id: c.otro });
    if (error && error.code !== "23505") {
      if (esTablaInexistente(error)) return NO_DISPONIBLE;
      log("bloquear", `error ${error.code ?? "?"}`); return falla(500, "Error interno");
    }
    return ok({ bloqueado_por_mi: true });
  }
  const { error } = await db.from("bloqueos_usuarios").delete().eq("bloqueador_id", userId).eq("bloqueado_id", c.otro);
  if (error) { if (esTablaInexistente(error)) return NO_DISPONIBLE; log("desbloquear", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
  return ok({ bloqueado_por_mi: false });
}

/**
 * POST /api/chat/reportes — body { viaje_id, mensaje_id?, motivo, detalle?, bloquear? }.
 * Con mensaje_id denuncia ese mensaje (debe ser del chat "viaje" de ese viaje y del otro participante); sin mensaje_id
 * denuncia al otro participante. Con bloquear: true además lo bloquea.
 */
export async function denunciar(db: ClienteDb, userId: string, body: unknown): Promise<Respuesta> {
  const b = (body ?? {}) as Record<string, unknown>;
  const motivo = String(b.motivo ?? "");
  if (!(MOTIVOS_DENUNCIA as readonly string[]).includes(motivo)) return falla(400, "Elegí un motivo de denuncia válido.");
  const u = await usuarioActivo(db, userId); if ("status" in u) return u;
  const c = await cargaYContraparte(db, userId, b.viaje_id); if ("status" in c) return c;
  if (await esAdmin(db, c.otro)) return falla(400, "No se puede denunciar al soporte de TILA.");

  let mensajeId: string | null = null, mensajeTexto: string | null = null;
  if (b.mensaje_id !== undefined && b.mensaje_id !== null && b.mensaje_id !== "") {
    mensajeId = String(b.mensaje_id);
    if (!RE_UUID.test(mensajeId)) return falla(400, "mensaje_id inválido.");
    const { data: m, error } = await db.from("mensajes_viaje").select("id, viaje_id, remitente_id, tipo_chat, mensaje").eq("id", mensajeId).maybeSingle();
    if (error) { log("mensaje", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
    if (!m || Number(m.viaje_id) !== Number(c.carga.id) || m.tipo_chat !== "viaje") return falla(404, "Mensaje no encontrado en este viaje.");
    if (String(m.remitente_id) !== c.otro) return falla(400, "Solo podés denunciar mensajes del otro participante del viaje.");
    mensajeTexto = String(m.mensaje ?? "").slice(0, 4000);
  } else {
    // Denuncia al usuario (sin mensaje): el índice único no la cubre; si ya hay una pendiente del mismo denunciante contra
    // la misma persona en el mismo viaje, no se repite (evita inundar el panel de moderación).
    const previa = await db.from("reportes_contenido").select("id").eq("denunciante_id", userId).eq("denunciado_id", c.otro)
      .eq("viaje_id", Number(c.carga.id)).is("mensaje_id", null).eq("estado", "pendiente").limit(1);
    if (previa.error && esTablaInexistente(previa.error)) return NO_DISPONIBLE;
    if (Array.isArray(previa.data) && previa.data.length > 0) {
      let bloqueado = false;
      if (b.bloquear === true) bloqueado = (await cambiarBloqueo(db, userId, { viaje_id: c.carga.id }, true)).status === 200;
      return ok({ denunciado: true, duplicada: true, bloqueado_por_mi: bloqueado }, 201);
    }
  }

  const { error } = await db.from("reportes_contenido").insert({
    denunciante_id: userId, denunciado_id: c.otro, viaje_id: Number(c.carga.id), mensaje_id: mensajeId,
    mensaje_texto: mensajeTexto, motivo, detalle: texto(b.detalle, 500),
  });
  if (error && error.code !== "23505") {
    if (esTablaInexistente(error)) return NO_DISPONIBLE;
    log("denunciar", `error ${error.code ?? "?"}`); return falla(500, "Error interno");
  }
  let bloqueado = false;
  if (b.bloquear === true) {
    const r = await cambiarBloqueo(db, userId, { viaje_id: c.carga.id }, true);
    bloqueado = r.status === 200;
  }
  return ok({ denunciado: true, duplicada: error?.code === "23505", bloqueado_por_mi: bloqueado }, 201);
}

// ─────────────────────────────── Admin: revisión ───────────────────────────────

/** GET /api/admin/reportes-contenido?estado=pendiente|todos → denuncias con nombres de las partes. */
export async function listarReportes(db: ClienteDb, adminId: string, estado: string | null): Promise<Respuesta> {
  const den = await autorizarAdmin(db as never, adminId); if (den) return den as Respuesta;
  let q = db.from("reportes_contenido").select("*").order("created_at", { ascending: false }).limit(200);
  if (estado !== "todos") q = q.eq("estado", "pendiente");
  const { data, error } = await q;
  if (error) { if (esTablaInexistente(error)) return NO_DISPONIBLE; log("listar", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
  const filas = (data ?? []) as Record<string, unknown>[];
  const ids = [...new Set(filas.flatMap((f) => [String(f.denunciante_id), String(f.denunciado_id)]))];
  const nombres = new Map<string, { nombre: string; rol: string; estado: string | null }>();
  if (ids.length) {
    const { data: us } = await db.from("usuarios").select("id, nombre, rol, estado_aprobacion").in("id", ids);
    for (const x of us ?? []) nombres.set(String(x.id), { nombre: String(x.nombre ?? ""), rol: String(x.rol ?? ""), estado: x.estado_aprobacion ?? null });
  }
  const { count } = await db.from("reportes_contenido").select("id", { count: "exact", head: true }).eq("estado", "pendiente");
  return ok({
    pendientes: count ?? filas.filter((f) => f.estado === "pendiente").length,
    reportes: filas.map((f) => ({ ...f, denunciante: nombres.get(String(f.denunciante_id)) ?? null, denunciado: nombres.get(String(f.denunciado_id)) ?? null })),
  });
}

/** PATCH /api/admin/reportes-contenido/[id] — body { estado: resuelto_sin_accion|resuelto_con_accion, resolucion }. */
export async function resolverReporte(db: ClienteDb, adminId: string, id: unknown, body: unknown): Promise<Respuesta> {
  const den = await autorizarAdmin(db as never, adminId); if (den) return den as Respuesta;
  const rid = Number(id);
  if (!Number.isSafeInteger(rid) || rid <= 0) return falla(400, "id inválido.");
  const b = (body ?? {}) as Record<string, unknown>;
  const estado = String(b.estado ?? "");
  if (estado !== "resuelto_sin_accion" && estado !== "resuelto_con_accion") return falla(400, "Estado de resolución inválido.");
  const resolucion = texto(b.resolucion, 500);
  if (!resolucion) return falla(400, "Indicá qué se resolvió (por ejemplo: advertencia, suspensión de la cuenta, sin infracción).");
  const { data, error } = await db.from("reportes_contenido")
    .update({ estado, resolucion, resuelto_por: adminId, resuelto_at: new Date().toISOString() })
    .eq("id", rid).eq("estado", "pendiente").select("id");
  if (error) { if (esTablaInexistente(error)) return NO_DISPONIBLE; log("resolver", `error ${error.code ?? "?"}`); return falla(500, "Error interno"); }
  if (!data || data.length === 0) return falla(409, "La denuncia no existe o ya estaba resuelta.");
  return ok({ id: rid, estado });
}
