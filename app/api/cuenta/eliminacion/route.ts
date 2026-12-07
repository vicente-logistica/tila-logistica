import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { estadoPropio, solicitarDesdeApp, cancelarPropia } from "../../../lib/eliminacion/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cuenta/eliminacion)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cuenta/eliminacion)");

const supabaseAdmin = createClient(_url, _roleKey);
const SIN_CACHE = { "Cache-Control": "no-store" };

/**
 * /api/cuenta/eliminacion — solicitud de eliminación de la cuenta de la SESIÓN FIRMADA (el header x-user-id se ignora).
 *   GET    → estado de la última solicitud propia.
 *   POST   → { password, confirmo: true } crea (o devuelve) la solicitud confirmada.
 *   DELETE → cancela la solicitud abierta (antes de ejecutarse).
 */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  try {
    const r = await estadoPropio(supabaseAdmin, s.userId);
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[cuenta/eliminacion] GET error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}

export async function POST(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400, headers: SIN_CACHE }); }
  try {
    const r = await solicitarDesdeApp(supabaseAdmin, s.userId, body, process.env.TILA_SESSION_SECRET);
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[cuenta/eliminacion] POST error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}

export async function DELETE(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  try {
    const r = await cancelarPropia(supabaseAdmin, s.userId);
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[cuenta/eliminacion] DELETE error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}
