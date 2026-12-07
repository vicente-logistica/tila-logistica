import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { solicitarDesdeWeb } from "../../../../lib/eliminacion/servidor";
import { ipDeRequest } from "../../../../lib/eliminacion/credenciales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cuenta/eliminacion/web)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cuenta/eliminacion/web)");

const supabaseAdmin = createClient(_url, _roleKey);
const SIN_CACHE = { "Cache-Control": "no-store" };

/**
 * POST /api/cuenta/eliminacion/web — formulario PÚBLICO de /eliminar-cuenta (sin sesión).
 * Body: { email, password, confirmo: true, sitio_web: "" }. Verifica credenciales (como el login, sin rehashear),
 * limita intentos por cuenta y por origen (claves HMAC, sin email ni IP en claro) y responde de forma genérica.
 * Solo acepta JSON: un formulario HTML de otro sitio no puede enviarlo sin CORS.
 */
export async function POST(req: Request) {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    return NextResponse.json({ error: "Formato inválido" }, { status: 415, headers: SIN_CACHE });
  }
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400, headers: SIN_CACHE }); }
  try {
    const r = await solicitarDesdeWeb(supabaseAdmin, body, ipDeRequest(req), process.env.TILA_SESSION_SECRET);
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[cuenta/eliminacion/web] error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}
