import { procesarEditarDeposito } from "../../../../../lib/empresas/gestionDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/empresas/[id]/depositos/[depositoId] — editar o desactivar (activo=false) un depósito propio. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; depositoId: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id, depositoId } = await params;
  return ejecutar("editar-deposito", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarEditarDeposito(supabaseServicio(), s.userId, id, depositoId, body));
  });
}
