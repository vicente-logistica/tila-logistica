import { procesarCrearTransportista } from "../../../lib/empresas/registroTransportista";
import { supabaseServicio, responder, moduloTransportistaApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/empresas/transportista — el usuario de la sesión registra su empresa transportista y queda como titular
 * (un chofer puede marcar `conduce` para manejar con la misma cuenta).
 */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  return ejecutar("transportista", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarCrearTransportista(supabaseServicio(), s.userId, body));
  });
}
