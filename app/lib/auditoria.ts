/**
 * Registro de AUDITORÍA de operaciones sensibles (p. ej. lo que hace un cliente suspendido). Se guarda en
 * `public.auditoria_operaciones` (migración S5, solo service_role). Si la tabla todavía no existe o falla la escritura,
 * queda una línea `[auditoria]` en los logs del servidor: la operación del usuario no se interrumpe.
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface EventoAuditoria {
  usuario_id: string;
  rol: string | null;
  accion: string;                       // p. ej. "cancelar_carga", "ver_historial"
  recurso?: string | null;              // p. ej. "carga:123"
  estado_cuenta?: string | null;        // estado_aprobacion al momento de la acción
  fuente_sesion?: string | null;        // cookie | bearer
  detalle?: Record<string, unknown> | null;
}

export async function registrarAuditoria(db: ClienteDb, e: EventoAuditoria, ahora: Date = new Date()): Promise<boolean> {
  const fila = {
    usuario_id: e.usuario_id, rol: e.rol, accion: e.accion, recurso: e.recurso ?? null, estado_cuenta: e.estado_cuenta ?? null,
    fuente_sesion: e.fuente_sesion ?? null, detalle: e.detalle ?? null, created_at: ahora.toISOString(),
  };
  try {
    const { error } = await db.from("auditoria_operaciones").insert([fila]);
    if (!error) return true;
  } catch { /* cae al log */ }
  console.warn("[auditoria]", JSON.stringify(fila));
  return false;
}
