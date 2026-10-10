import bcrypt from "bcryptjs";
import { registrarConsentimiento } from "../../../lib/consentimiento";
import { setCookieSesion } from "../../../lib/auth/sesion";
import { procesarRegistroDadora } from "../../../lib/empresas/registroDadora";
import { supabaseServicio, responder, moduloApagado, leerJson, JSON_INVALIDO, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/empresas/registro-dadora — alta pública de una EMPRESA DADORA DE CARGAS (formulario de d19b4b2 modernizado).
 * Crea la cuenta del responsable (rol cliente), la empresa (pendiente de verificación), su pertenencia de titular, el
 * depósito principal y los consentimientos legales. Emite la sesión firmada, igual que el alta de particular.
 */
export async function POST(req: Request) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  return ejecutar("registro-dadora", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    const db = supabaseServicio();
    const r = await procesarRegistroDadora({
      db,
      hashPassword: (p) => bcrypt.hash(p, 10),
      registrarConsentimiento: (usuarioId) => registrarConsentimiento({ supabaseAdmin: db, usuarioId, documentos: ["terminos", "privacidad"], req }),
    }, body);
    const res = responder(r);
    if (r.status === 201 && r.usuarioId) {
      const cookie = setCookieSesion(req, r.usuarioId);
      if (cookie) res.headers.append("Set-Cookie", cookie);
    }
    return res;
  });
}
