import { procesarRevocarInvitacion } from "../../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, ejecutar } from "../../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/empresas/[id]/invitaciones/[invitacionId] — revoca una invitación pendiente (no borra la fila). */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string; invitacionId: string }> }) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id, invitacionId } = await params;
  return ejecutar("invitaciones-revocar", async () => responder(await procesarRevocarInvitacion(supabaseServicio(), s.userId, id, invitacionId)));
}
