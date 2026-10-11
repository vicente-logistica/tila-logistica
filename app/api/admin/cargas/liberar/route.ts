import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../../lib/auth/sesion";
import { procesarLiberarViaje } from "../../../../lib/liberarViaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/cargas/liberar)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/cargas/liberar)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * POST { carga_id, motivo } — el admin libera un viaje en curso (chofer bloqueado de inmediato): antes del retiro vuelve a
 * disponibles; con la carga retirada pasa a "Incidencia" (reasignación supervisada en incidencia/reasignar).
 * Ver app/lib/liberarViaje.ts.
 */
export async function POST(req: Request) {
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 }); }
  const auth = resolverUsuario(req, CRITICA);
  const r = await procesarLiberarViaje(supabaseAdmin, auth.userId, body, auth.fuente);
  return NextResponse.json(r.body, { status: r.status });
}
