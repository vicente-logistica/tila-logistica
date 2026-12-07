import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../../lib/auth/requerirSesion";
import { procesarVencimientos } from "../../../../lib/eliminacion/servidor";
import { almacenBorradoSupabase } from "../../../../lib/eliminacion/archivos";
import { baseStorage } from "../../../../lib/almacenSupabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/eliminaciones/vencimientos)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/eliminaciones/vencimientos)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * POST /api/admin/eliminaciones/vencimientos — aplica la política de retención a lo vencido (respeta reclamos abiertos;
 * lo contable y los consentimientos pasan a revisión manual) y reintenta archivos pendientes. Solo admin.
 */
export async function POST(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  try {
    const r = await procesarVencimientos(supabaseAdmin, s.userId, almacenBorradoSupabase(supabaseAdmin), baseStorage());
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[admin/eliminaciones/vencimientos] error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
