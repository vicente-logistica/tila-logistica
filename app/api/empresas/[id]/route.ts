import { procesarVerEmpresa, procesarEditarEmpresa } from "../../../lib/empresas/gestionDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/[id] — datos de la empresa (solo si el usuario de la sesión pertenece a ella). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("ver", async () => responder(await procesarVerEmpresa(supabaseServicio(), s.userId, id)));
}

/** PATCH /api/empresas/[id] — editar datos (titular / administrador). El CUIT no se edita. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("editar", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarEditarEmpresa(supabaseServicio(), s.userId, id, body));
  });
}
