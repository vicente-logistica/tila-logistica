import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../../lib/auth/sesion";
import { procesarCambioEstadoAdmin } from "../../../../lib/estadoViajeAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (admin/cargas/estado)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (admin/cargas/estado)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * PATCH { carga_id, nuevo_estado } — cambio manual del estado de un viaje en curso por el admin. Solo estados del flujo,
 * nunca "pendiente" ni sobre una incidencia; auditado. Ver app/lib/estadoViajeAdmin.ts.
 */
export async function PATCH(req: Request) {
  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 }); }
  const auth = resolverUsuario(req, CRITICA);
  const r = await procesarCambioEstadoAdmin(supabaseAdmin, auth.userId, body, auth.fuente);
  return NextResponse.json(r.body, { status: r.status });
}
