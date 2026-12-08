import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { procesarContrapartes } from "../../../lib/contrapartesServidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (usuarios/contrapartes)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (usuarios/contrapartes)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * GET /api/usuarios/contrapartes?cargas=1,2,3 — nombre, teléfono y batería de la otra parte de cada viaje, solo para las
 * partes del viaje o un administrador (ver lib/contrapartesServidor.ts). Exige la sesión firmada; el header x-user-id se ignora.
 */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  try {
    const r = await procesarContrapartes(supabaseAdmin, s.userId, new URL(req.url).searchParams.get("cargas"));
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[usuarios/contrapartes] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
