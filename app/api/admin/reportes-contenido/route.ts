import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { listarReportes } from "../../../lib/moderacion/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/reportes-contenido)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/reportes-contenido)");

const supabaseAdmin = createClient(_url, _roleKey);
const SIN_CACHE = { "Cache-Control": "no-store" };

/** GET /api/admin/reportes-contenido?estado=pendiente|todos — denuncias del chat. SOLO admin con sesión firmada. */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  try {
    const r = await listarReportes(supabaseAdmin, s.userId, new URL(req.url).searchParams.get("estado"));
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[admin/reportes-contenido] error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}
