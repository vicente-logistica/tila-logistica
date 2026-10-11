import { registrarAuditoria } from "./auditoria.ts";

/**
 * LIBERAR un viaje para reasignarlo (decisión 2026-10-11): cuando el admin bloquea de inmediato a un chofer (fraude, riesgo
 * grave, disposición legal), sus viajes en curso vuelven a `pendiente` sin chofer y los toma otro desde "Cargas
 * disponibles". No se borra nada: evidencias, paradas, chat y pago quedan como estaban, y la acción queda auditada.
 *
 * Antes del retiro ("Chofer asignado", "En camino") se libera directo. Con la carga ya retirada la mercadería está en el
 * vehículo del chofer: el admin debe coordinar la entrega y confirmar con `forzar: true`.
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };

export const ESTADOS_EN_CURSO = ["Chofer asignado", "En camino", "Carga retirada", "En ruta", "Descarga completada"] as const;
export const ESTADOS_ANTES_DEL_RETIRO = ["Chofer asignado", "En camino"];

export async function procesarLiberarViaje(db: ClienteDb, adminId: string | null, body: unknown, fuenteSesion: string | null = null,
  ahora: Date = new Date()): Promise<Resultado> {
  if (!adminId) return { status: 401, body: { error: "No autorizado" } };
  const { data: admin } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", adminId).maybeSingle();
  if (!admin || admin.rol !== "admin" || admin.eliminado || admin.estado_aprobacion === "bloqueado") {
    return { status: 403, body: { error: "Prohibido: solo administradores" } };
  }

  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const cargaId = Number(b.carga_id);
  const motivo = typeof b.motivo === "string" ? b.motivo.trim() : "";
  if (!Number.isInteger(cargaId) || cargaId <= 0) return { status: 400, body: { error: "carga_id inválido" } };
  if (motivo.length < 3 || motivo.length > 300) return { status: 400, body: { error: "Indicá el motivo de la reasignación." } };

  const { data: carga } = await db.from("cargas").select("id, chofer_id, estado, pago_estado").eq("id", cargaId).maybeSingle();
  if (!carga) return { status: 404, body: { error: "Viaje no encontrado" } };
  if (!carga.chofer_id || !(ESTADOS_EN_CURSO as readonly string[]).includes(String(carga.estado))) {
    return { status: 409, body: { error: `Solo se libera un viaje en curso con chofer (estado actual: "${carga.estado}").` } };
  }
  const yaRetirada = !ESTADOS_ANTES_DEL_RETIRO.includes(String(carga.estado));
  if (yaRetirada && b.forzar !== true) {
    return { status: 409, body: { error: "La carga ya fue retirada: coordiná la entrega con el chofer y confirmá la liberación.", requiere_forzar: true } };
  }

  // Condicionado al chofer y al estado leídos: si cambiaron en el medio (otro admin, el propio chofer), no pisa nada.
  const { data: liberadas, error } = await db.from("cargas")
    .update({ estado: "pendiente", chofer_id: null, tracking: false, hora_inicio: null, hora_aceptacion: null })
    .eq("id", cargaId).eq("chofer_id", carga.chofer_id).eq("estado", carga.estado).select("id");
  if (error) return { status: 500, body: { error: "Error al liberar el viaje" } };
  if (!liberadas?.length) return { status: 409, body: { error: "El viaje cambió mientras tanto: recargá y volvé a intentar." } };

  await registrarAuditoria(db, {
    usuario_id: String(admin.id), rol: "admin", accion: "liberar_viaje", recurso: `carga:${cargaId}`,
    estado_cuenta: admin.estado_aprobacion ?? null, fuente_sesion: fuenteSesion,
    detalle: { chofer_anterior: carga.chofer_id, estado_anterior: carga.estado, pago_estado: carga.pago_estado ?? null, motivo, forzado: yaRetirada },
  }, ahora);
  return { status: 200, body: { ok: true, carga_id: cargaId, estado_anterior: carga.estado } };
}
