import { procesarListarDepositos, procesarCrearDeposito } from "../../../../lib/empresas/gestionDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/[id]/depositos — depósitos activos (para elegir el origen al publicar). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("depositos", async () => responder(await procesarListarDepositos(supabaseServicio(), s.userId, id)));
}

/** POST /api/empresas/[id]/depositos — nuevo depósito (titular / administrador). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("crear-deposito", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarCrearDeposito(supabaseServicio(), s.userId, id, body));
  });
}
