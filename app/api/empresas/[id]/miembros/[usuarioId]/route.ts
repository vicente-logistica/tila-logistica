import { procesarEditarMiembro } from "../../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/empresas/[id]/miembros/[usuarioId] — roles y estado de un miembro (titular / administrador). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; usuarioId: string }> }) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id, usuarioId } = await params;
  return ejecutar("miembros-editar", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarEditarMiembro(supabaseServicio(), s.userId, id, usuarioId, body));
  });
}
