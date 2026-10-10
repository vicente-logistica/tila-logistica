import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { procesarVehiculosDeMisViajes } from "../../../lib/vehiculosServidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (cargas/vehiculos-cliente)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (cargas/vehiculos-cliente)");

const supabaseAdmin = createClient(_url, _roleKey);

/**
 * GET /api/cargas/vehiculos-cliente — vehículo activo de los choferes asignados a los viajes del cliente de la SESIÓN
 * FIRMADA (reemplaza la lectura anon R16 de panel-cliente; ver lib/vehiculosServidor.ts). El header x-user-id se ignora.
 */
export async function GET(req: Request) {
  const s = requerirSesion(req);
  if (!s.ok) return NextResponse.json(s.body, { status: s.status });
  try {
    const r = await procesarVehiculosDeMisViajes(supabaseAdmin, s.userId);
    return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[cargas/vehiculos-cliente] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}
