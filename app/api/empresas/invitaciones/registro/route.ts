import bcrypt from "bcryptjs";
import { registrarConsentimiento } from "../../../../lib/consentimiento";
import { setCookieSesion } from "../../../../lib/auth/sesion";
import { procesarRegistroConInvitacion } from "../../../../lib/empresas/miembrosEmpresa";
import { supabaseServicio, responder, moduloTransportistaApagado, leerJson, JSON_INVALIDO, ejecutar } from "../../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/empresas/invitaciones/registro — público CON token: crea la cuenta (rol `empresa`) de un administrador o
 * despachante invitado por email que todavía no tiene cuenta, y acepta la invitación. No aplica a choferes.
 */
export async function POST(req: Request) {
  const apagado = moduloTransportistaApagado();
  if (apagado) return apagado;
  return ejecutar("invitaciones-registro", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    const db = supabaseServicio();
    const r = await procesarRegistroConInvitacion({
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
