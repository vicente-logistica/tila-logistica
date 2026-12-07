import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { estadoBloqueo, cambiarBloqueo } from "../../../lib/moderacion/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (chat/bloqueos)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (chat/bloqueos)");

const supabaseAdmin = createClient(_url, _roleKey);
const SIN_CACHE = { "Cache-Control": "no-store" };

/**
 * /api/chat/bloqueos — bloqueo del otro participante de un viaje (política UGC de Google Play). Sesión FIRMADA.
 *   GET    ?viaje_id= → { bloqueado_por_mi, me_bloqueo }
 *   POST   { viaje_id } → bloquea
 *   DELETE { viaje_id } → desbloquea
 */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  try {
    const r = await estadoBloqueo(supabaseAdmin, s.userId, new URL(req.url).searchParams.get("viaje_id"));
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[chat/bloqueos] GET error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}

async function cambiar(req: Request, bloquear: boolean) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400, headers: SIN_CACHE }); }
  try {
    const r = await cambiarBloqueo(supabaseAdmin, s.userId, body, bloquear);
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[chat/bloqueos] error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}

export async function POST(req: Request) { return cambiar(req, true); }
export async function DELETE(req: Request) { return cambiar(req, false); }
