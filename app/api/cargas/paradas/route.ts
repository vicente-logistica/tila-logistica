import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario } from "../../../lib/auth/sesion";
import { procesarLeerParadas } from "../../../lib/paradasServidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cargas/paradas)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cargas/paradas)");

const supabaseAdmin = createClient(_url, _roleKey);

/** GET ?ids=1,2,3 — paradas de las cargas que el usuario puede ver (reemplaza la lectura anon de `paradas_viaje`). */
export async function GET(req: Request) {
  const ids = new URL(req.url).searchParams.get("ids");
  const r = await procesarLeerParadas(supabaseAdmin, resolverUsuario(req).userId, ids);
  return NextResponse.json(r.body, { status: r.status });
}
