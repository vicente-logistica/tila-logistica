import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { procesarEvidenciasAdmin } from "../../../lib/adminArchivos";
import { almacenSupabase, baseStorage } from "../../../lib/almacenSupabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/evidencias)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/evidencias)");

const supabaseAdmin = createClient(_url, _roleKey);

/** GET /api/admin/evidencias?carga_id= — evidencias de un viaje con la foto firmada. Sesión firmada de una cuenta admin. */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  const cargaId = new URL(req.url).searchParams.get("carga_id");
  try {
    const r = await procesarEvidenciasAdmin(supabaseAdmin, almacenSupabase(supabaseAdmin), baseStorage(), s.userId, cargaId);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[admin/evidencias] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
