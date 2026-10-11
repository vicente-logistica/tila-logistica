import { registrarAuditoria } from "./auditoria.ts";
import { motivoBloqueoCuenta } from "./estadoCuenta.ts";

/**
 * LIBERAR un viaje e INCIDENCIAS (decisiones 2026-10-11): cuando el admin bloquea de inmediato a un chofer (fraude, riesgo
 * grave, disposición legal) resuelve sus viajes en curso. No se borra nada: evidencias, paradas, chat, GPS (última
 * posición) y pago quedan como estaban, y cada paso queda auditado.
 *
 *  · Antes del retiro ("Chofer asignado", "En camino"): la mercadería sigue en el origen → el viaje vuelve a `pendiente`
 *    sin chofer y lo toma otro desde "Cargas disponibles".
 *  · Con la carga ya retirada: NUNCA vuelve a disponibles (otro chofer iría al origen y la mercadería no está ahí). Pasa a
 *    `Incidencia` y CONSERVA el chofer_id (quién tiene la mercadería). El admin coordina el transbordo y la REASIGNA a un
 *    chofer habilitado (procesarReasignarIncidencia): sigue en "Carga retirada" con el chofer nuevo, que ya no puede
 *    cancelarlo (solo se cancela antes del retiro).
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };

export const ESTADOS_EN_CURSO = ["Chofer asignado", "En camino", "Carga retirada", "En ruta", "Descarga completada"] as const;
export const ESTADOS_ANTES_DEL_RETIRO = ["Chofer asignado", "En camino"];
/** Viaje con la mercadería ya retirada cuyo chofer no puede seguir: lo resuelve un admin (reasignación supervisada). */
export const ESTADO_INCIDENCIA = "Incidencia";
/** Estado en que el chofer nuevo retoma un viaje en incidencia (la mercadería ya salió del origen). */
export const ESTADO_REANUDACION = "Carga retirada";

async function adminOperativo(db: ClienteDb, adminId: string | null): Promise<Resultado | { admin: Record<string, unknown> }> {
  if (!adminId) return { status: 401, body: { error: "No autorizado" } };
  const { data: admin } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", adminId).maybeSingle();
  if (!admin || admin.rol !== "admin" || admin.eliminado || admin.estado_aprobacion === "bloqueado") {
    return { status: 403, body: { error: "Prohibido: solo administradores" } };
  }
  return { admin };
}

function leerCuerpo(body: unknown): { b: Record<string, unknown>; cargaId: number; motivo: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return { b, cargaId: Number(b.carga_id), motivo: typeof b.motivo === "string" ? b.motivo.trim() : "" };
}

export async function procesarLiberarViaje(db: ClienteDb, adminId: string | null, body: unknown, fuenteSesion: string | null = null,
  ahora: Date = new Date()): Promise<Resultado> {
  const a = await adminOperativo(db, adminId);
  if (!("admin" in a)) return a;
  const { admin } = a;

  const { cargaId, motivo } = leerCuerpo(body);
  if (!Number.isInteger(cargaId) || cargaId <= 0) return { status: 400, body: { error: "carga_id inválido" } };
  if (motivo.length < 3 || motivo.length > 300) return { status: 400, body: { error: "Indicá el motivo de la reasignación." } };

  const { data: carga } = await db.from("cargas").select("id, chofer_id, estado, pago_estado").eq("id", cargaId).maybeSingle();
  if (!carga) return { status: 404, body: { error: "Viaje no encontrado" } };
  if (!carga.chofer_id || !(ESTADOS_EN_CURSO as readonly string[]).includes(String(carga.estado))) {
    return { status: 409, body: { error: `Solo se libera un viaje en curso con chofer (estado actual: "${carga.estado}").` } };
  }
  const yaRetirada = !ESTADOS_ANTES_DEL_RETIRO.includes(String(carga.estado));

  // Antes del retiro: vuelve a disponibles. Con la carga retirada: Incidencia, mismo chofer (custodia), sin tocar horarios
  // ni posición. Condicionado al chofer y al estado leídos: si cambiaron en el medio (otro admin, el chofer), no pisa nada.
  const cambios = yaRetirada
    ? { estado: ESTADO_INCIDENCIA, tracking: false }
    : { estado: "pendiente", chofer_id: null, tracking: false, hora_inicio: null, hora_aceptacion: null };
  const { data: actualizadas, error } = await db.from("cargas").update(cambios)
    .eq("id", cargaId).eq("chofer_id", carga.chofer_id).eq("estado", carga.estado).select("id");
  if (error) return { status: 500, body: { error: "Error al liberar el viaje" } };
  if (!actualizadas?.length) return { status: 409, body: { error: "El viaje cambió mientras tanto: recargá y volvé a intentar." } };

  await registrarAuditoria(db, {
    usuario_id: String(admin.id), rol: "admin", accion: yaRetirada ? "abrir_incidencia" : "liberar_viaje", recurso: `carga:${cargaId}`,
    estado_cuenta: (admin.estado_aprobacion as string | null) ?? null, fuente_sesion: fuenteSesion,
    detalle: { chofer_anterior: carga.chofer_id, estado_anterior: carga.estado, pago_estado: carga.pago_estado ?? null, motivo },
  }, ahora);
  return { status: 200, body: { ok: true, carga_id: cargaId, estado_anterior: carga.estado, estado_nuevo: cambios.estado, incidencia: yaRetirada } };
}

/**
 * REASIGNACIÓN SUPERVISADA de un viaje en `Incidencia` (POST { carga_id, chofer_id, motivo }): el admin ya coordinó el
 * transbordo y elige un chofer HABILITADO para operaciones nuevas (aprobado, no suspendido/bloqueado/eliminado), distinto
 * del anterior. El viaje sigue en "Carga retirada" con el chofer nuevo; los horarios anteriores quedan en la auditoría.
 * El pago al chofer (`pago_chofer`) lo cobra quien lo finaliza; una liquidación parcial al anterior la decide el admin.
 */
export async function procesarReasignarIncidencia(db: ClienteDb, adminId: string | null, body: unknown, fuenteSesion: string | null = null,
  ahora: Date = new Date()): Promise<Resultado> {
  const a = await adminOperativo(db, adminId);
  if (!("admin" in a)) return a;
  const { admin } = a;

  const { b, cargaId, motivo } = leerCuerpo(body);
  const nuevoId = typeof b.chofer_id === "string" ? b.chofer_id.trim() : "";
  if (!Number.isInteger(cargaId) || cargaId <= 0) return { status: 400, body: { error: "carga_id inválido" } };
  if (!nuevoId) return { status: 400, body: { error: "Elegí el chofer que retoma el viaje." } };
  if (motivo.length < 3 || motivo.length > 300) return { status: 400, body: { error: "Indicá cómo se coordinó el transbordo." } };

  const { data: carga } = await db.from("cargas")
    .select("id, chofer_id, estado, pago_estado, hora_aceptacion, hora_inicio").eq("id", cargaId).maybeSingle();
  if (!carga) return { status: 404, body: { error: "Viaje no encontrado" } };
  if (carga.estado !== ESTADO_INCIDENCIA) {
    return { status: 409, body: { error: `Solo se reasigna un viaje en incidencia (estado actual: "${carga.estado}").` } };
  }
  if (String(carga.chofer_id) === nuevoId) return { status: 409, body: { error: "Elegí un chofer distinto del anterior." } };

  const { data: chofer } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", nuevoId).maybeSingle();
  if (!chofer || chofer.rol !== "chofer") return { status: 404, body: { error: "Chofer no encontrado" } };
  const bloqueo = motivoBloqueoCuenta(chofer, "nueva");
  if (bloqueo) return { status: 409, body: { error: "Ese chofer no está habilitado para tomar viajes." } };

  const { data: actualizadas, error } = await db.from("cargas")
    .update({ estado: ESTADO_REANUDACION, chofer_id: nuevoId, hora_aceptacion: ahora.toISOString(), tracking: false })
    .eq("id", cargaId).eq("chofer_id", carga.chofer_id).eq("estado", ESTADO_INCIDENCIA).select("id");
  if (error) return { status: 500, body: { error: "Error al reasignar el viaje" } };
  if (!actualizadas?.length) return { status: 409, body: { error: "El viaje cambió mientras tanto: recargá y volvé a intentar." } };

  await registrarAuditoria(db, {
    usuario_id: String(admin.id), rol: "admin", accion: "reasignar_incidencia", recurso: `carga:${cargaId}`,
    estado_cuenta: (admin.estado_aprobacion as string | null) ?? null, fuente_sesion: fuenteSesion,
    detalle: {
      chofer_anterior: carga.chofer_id, chofer_nuevo: nuevoId, motivo, pago_estado: carga.pago_estado ?? null,
      hora_aceptacion_anterior: carga.hora_aceptacion ?? null, hora_inicio_anterior: carga.hora_inicio ?? null,
    },
  }, ahora);
  return { status: 200, body: { ok: true, carga_id: cargaId, chofer_nuevo: nuevoId, estado_nuevo: ESTADO_REANUDACION } };
}
