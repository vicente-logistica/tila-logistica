import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../../lib/auth/requerirSesion";
import { procesarSubidaEvidencia } from "../../../../lib/archivosPrivados";
import { almacenSupabase, baseStorage } from "../../../../lib/almacenSupabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cargas/evidencia/subida)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cargas/evidencia/subida)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * POST /api/cargas/evidencia/subida — token de subida firmada para una foto de evidencia. Solo el chofer ASIGNADO a la carga
 * (sesión firmada; el header x-user-id se ignora) y con la carga en un estado operativo.
 */
export async function POST(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 }); }
  try {
    const r = await procesarSubidaEvidencia(supabaseAdmin, almacenSupabase(supabaseAdmin), baseStorage(), s.userId, body);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[cargas/evidencia/subida] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
