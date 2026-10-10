import { procesarConvertirEnEmpresa } from "../../../lib/empresas/registroDadora";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/empresas/convertir — un dador particular registra su empresa dadora (conserva cuenta e historial). */
export async function POST(req: Request) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  return ejecutar("convertir", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarConvertirEnEmpresa(supabaseServicio(), s.userId, body));
  });
}
