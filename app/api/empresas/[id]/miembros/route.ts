import { procesarListarMiembros } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/[id]/miembros — miembros de la transportista (titular / administrador). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("miembros", async () => responder(await procesarListarMiembros(supabaseServicio(), s.userId, id)));
}
