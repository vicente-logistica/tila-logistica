import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../../lib/auth/requerirSesion";
import { accionAdmin } from "../../../../lib/eliminacion/servidor";
import { almacenBorradoSupabase } from "../../../../lib/eliminacion/archivos";
import { baseStorage } from "../../../../lib/almacenSupabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/eliminaciones/[id])");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/eliminaciones/[id])");

const supabaseAdmin = createClient(_url, _roleKey);
const SIN_CACHE = { "Cache-Control": "no-store" };

/**
 * POST /api/admin/eliminaciones/{id} — acciones del admin sobre una solicitud:
 *   verificar · rechazar · cancelar · confirmar_conciliacion · marcar_reclamo · registrar_excepcion · reevaluar ·
 *   ejecutar (exige { confirmacion: "ELIMINAR" }; IRREVERSIBLE) · reintentar_archivos.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status, headers: SIN_CACHE });
  const { id } = await params;
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400, headers: SIN_CACHE }); }
  try {
    const r = await accionAdmin(supabaseAdmin, s.userId, id, body, almacenBorradoSupabase(supabaseAdmin), baseStorage());
    return NextResponse.json(r.body, { status: r.status, headers: SIN_CACHE });
  } catch (e) {
    console.error("[admin/eliminaciones/id] error:", e instanceof Error ? e.message : "desconocido");
    return NextResponse.json({ error: "Error interno" }, { status: 500, headers: SIN_CACHE });
  }
}
