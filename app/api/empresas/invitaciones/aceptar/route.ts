import { procesarAceptarInvitacion } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/empresas/invitaciones/aceptar — el usuario de la SESIÓN acepta una invitación dirigida a su email o DNI. */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  return ejecutar("invitaciones-aceptar", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarAceptarInvitacion(supabaseServicio(), s.userId, body));
  });
}
