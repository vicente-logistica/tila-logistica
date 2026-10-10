import { procesarVerInvitacion } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/empresas/invitaciones/ver — público CON token (en el body, nunca en la URL): empresa que invita y roles,
 * sin datos personales. Sin token válido → 404.
 */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  return ejecutar("invitaciones-ver", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarVerInvitacion(supabaseServicio(), body));
  });
}
