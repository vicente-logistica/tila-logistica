import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../../../lib/auth/requerirSesion";
import { procesarDocumentacionChoferAdmin } from "../../../../../lib/adminArchivos";
import { almacenSupabase, baseStorage } from "../../../../../lib/almacenSupabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/choferes/[id]/documentacion)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/choferes/[id]/documentacion)");

const supabaseAdmin = createClient(_url, _roleKey);

/** GET — documentación de un chofer con URLs firmadas. Sesión firmada de una cuenta admin (x-user-id se ignora). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  const { id } = await params;
  try {
    const r = await procesarDocumentacionChoferAdmin(supabaseAdmin, almacenSupabase(supabaseAdmin), baseStorage(), s.userId, id);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[admin/choferes/documentacion] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
