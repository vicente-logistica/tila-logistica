import bcrypt from "bcryptjs";
import { registrarConsentimiento } from "../../../lib/consentimiento";
import { setCookieSesion } from "../../../lib/auth/sesion";
import { procesarRegistroTransportista } from "../../../lib/empresas/registroTransportista";
import { supabaseServicio, responder, moduloTransportistaApagado, leerJson, JSON_INVALIDO, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/empresas/registro-transportista — alta pública de una EMPRESA TRANSPORTISTA. Crea la cuenta del responsable
 * (rol `empresa`), la empresa (pendiente de verificación), su pertenencia de titular y los consentimientos legales.
 * Emite la sesión firmada. Solo con TILA_MODULO_EMPRESAS=completo.
 */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  return ejecutar("registro-transportista", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    const db = supabaseServicio();
    const r = await procesarRegistroTransportista({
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
