import { procesarConfirmarDocumento } from "../../../../../lib/empresas/gestionDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar, almacenDocumentos } from "../../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/empresas/[id]/documentacion/confirmar — registra el documento subido (queda pendiente de validación). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("confirmar-documento", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    const db = supabaseServicio();
    return responder(await procesarConfirmarDocumento({ db, almacen: almacenDocumentos(db) }, s.userId, id, body));
  });
}
