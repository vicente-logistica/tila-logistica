import { procesarListarInvitaciones, procesarCrearInvitacion } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/[id]/invitaciones — invitaciones de la empresa (sin tokens). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("invitaciones", async () => responder(await procesarListarInvitaciones(supabaseServicio(), s.userId, id)));
}

/** POST /api/empresas/[id]/invitaciones — invita por email o DNI con roles; el token se devuelve UNA sola vez. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("invitaciones-crear", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarCrearInvitacion(supabaseServicio(), s.userId, id, body));
  });
}
