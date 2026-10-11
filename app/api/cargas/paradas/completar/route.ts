import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../../lib/auth/sesion";
import { procesarCompletarParada } from "../../../../lib/paradasServidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cargas/paradas/completar)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cargas/paradas/completar)");

const supabaseAdmin = createClient(_url, _roleKey);

/** POST { parada_id } — el chofer asignado marca una parada como completada (reemplaza el UPDATE anon). */
export async function POST(req: Request) {
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 }); }
  const r = await procesarCompletarParada(supabaseAdmin, resolverUsuario(req, CRITICA).userId, body);
  return NextResponse.json(r.body, { status: r.status });
}
