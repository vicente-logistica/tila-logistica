import { procesarRechazarInvitacion } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/empresas/invitaciones/rechazar — el usuario de la SESIÓN rechaza una invitación dirigida a él. */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  return ejecutar("invitaciones-rechazar", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarRechazarInvitacion(supabaseServicio(), s.userId, body));
  });
}
