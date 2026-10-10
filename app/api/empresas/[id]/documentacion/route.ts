import { procesarListarDocumentos, procesarSolicitarSubida } from "../../../../lib/empresas/gestionDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar, almacenDocumentos } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/[id]/documentacion — documentación propia con URLs de descarga firmadas (60 s). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("documentos", async () => {
    const db = supabaseServicio();
    return responder(await procesarListarDocumentos({ db, almacen: almacenDocumentos(db) }, s.userId, id));
  });
}

/** POST /api/empresas/[id]/documentacion — pide una URL firmada para subir un documento al bucket privado. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("subir-documento", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    const db = supabaseServicio();
    return responder(await procesarSolicitarSubida({ db, almacen: almacenDocumentos(db) }, s.userId, id, body));
  });
}
