import { registrarAuditoria } from "./auditoria.ts";
import { ESTADOS_EN_CURSO, ESTADO_INCIDENCIA } from "./liberarViaje.ts";

/**
 * Cambio MANUAL del estado de un viaje por el admin (PATCH /api/admin/cargas/estado; botones de estado de la tarjeta).
 * Antes aceptaba cualquier texto sobre cualquier carga, sin auditoría: permitía devolver a "pendiente" una carga ya
 * retirada (saltando la incidencia), marcar "en curso" una carga sin chofer o reabrir un viaje finalizado (y cobrado).
 *
 * Ahora (2026-10-11): solo estados del flujo del chofer, solo sobre un viaje EN CURSO con chofer, nunca sobre una
 * incidencia (se resuelve con la reasignación supervisada) y condicionado al estado leído. Queda auditado.
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };

export const ESTADOS_ADMIN_DESTINO = [...ESTADOS_EN_CURSO, "Viaje finalizado"] as readonly string[];

export async function procesarCambioEstadoAdmin(db: ClienteDb, adminId: string | null, body: unknown, fuenteSesion: string | null = null,
  ahora: Date = new Date()): Promise<Resultado> {
  if (!adminId) return { status: 401, body: { error: "No autorizado: falta x-user-id" } };
  const { data: admin } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", adminId).maybeSingle();
  if (!admin) return { status: 401, body: { error: "No autorizado: usuario no encontrado" } };
  if (admin.rol !== "admin" || admin.eliminado || admin.estado_aprobacion === "bloqueado") {
    return { status: 403, body: { error: "Prohibido: solo administradores pueden cambiar el estado" } };
  }

  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const cargaId = Number(b.carga_id);
  const nuevo = b.nuevo_estado;
  if (!Number.isInteger(cargaId) || cargaId <= 0) return { status: 400, body: { error: "Falta carga_id" } };
  if (typeof nuevo !== "string" || !ESTADOS_ADMIN_DESTINO.includes(nuevo)) {
    return { status: 400, body: { error: "Estado no permitido. Para liberar o reasignar un viaje usá \"Liberar viaje\"." } };
  }

  const { data: carga } = await db.from("cargas").select("id, estado, chofer_id").eq("id", cargaId).maybeSingle();
  if (!carga) return { status: 404, body: { error: "Carga no encontrada" } };
  if (carga.estado === ESTADO_INCIDENCIA) {
    return { status: 409, body: { error: "El viaje está en incidencia: resolvelo con la reasignación supervisada." } };
  }
  if (!carga.chofer_id || !(ESTADOS_EN_CURSO as readonly string[]).includes(String(carga.estado))) {
    return { status: 409, body: { error: `Solo se cambia el estado de un viaje en curso con chofer (estado actual: "${carga.estado}").` } };
  }
  if (carga.estado === nuevo) return { status: 200, body: { ok: true, sin_cambios: true } };

  const upd: Record<string, unknown> = { estado: nuevo };
  if (nuevo === "Viaje finalizado") { upd.tracking = false; upd.hora_finalizacion = ahora.toISOString(); }
  const { data: actualizadas, error } = await db.from("cargas").update(upd)
    .eq("id", cargaId).eq("estado", carga.estado).eq("chofer_id", carga.chofer_id).select("id");
  if (error) return { status: 500, body: { error: "Error al actualizar el estado" } };
  if (!actualizadas?.length) return { status: 409, body: { error: "El viaje cambió mientras tanto: recargá y volvé a intentar." } };

  await registrarAuditoria(db, {
    usuario_id: String(admin.id), rol: "admin", accion: "admin_estado_viaje", recurso: `carga:${cargaId}`,
    estado_cuenta: admin.estado_aprobacion ?? null, fuente_sesion: fuenteSesion,
    detalle: { estado_anterior: carga.estado, estado_nuevo: nuevo, chofer_id: carga.chofer_id },
  }, ahora);
  return { status: 200, body: { ok: true } };
}

/**
 * ¿Se puede BORRAR una carga (DELETE /api/admin/cargas)? El borrado es físico (carga + paradas) y deja huérfanas evidencias
 * y chat: solo se admite para publicaciones que nunca tuvieron chofer ni pago. Todo viaje con chofer, en curso, en
 * incidencia, finalizado o con un pago registrado conserva su historial (2026-10-11). Devuelve el motivo, o null.
 */
export const PAGOS_QUE_IMPIDEN_BORRAR = ["pagado", "pendiente_proceso", "requiere_revision"];

export function motivoNoEliminable(carga: { estado?: string | null; chofer_id?: string | null; pago_estado?: string | null }): string | null {
  if (carga.chofer_id) return "El viaje tiene chofer: no se borra (conserva el historial). Usá \"Liberar viaje\" si hay que reasignarlo.";
  const estado = String(carga.estado ?? "");
  if ((ESTADOS_EN_CURSO as readonly string[]).includes(estado) || estado === ESTADO_INCIDENCIA || estado === "Viaje finalizado") {
    return `Un viaje en estado "${estado}" no se borra (conserva el historial).`;
  }
  if (carga.pago_estado && PAGOS_QUE_IMPIDEN_BORRAR.includes(carga.pago_estado)) {
    return "El viaje tiene un pago registrado: no se borra (conserva el historial de pagos).";
  }
  return null;
}
