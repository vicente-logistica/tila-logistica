import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../lib/auth/sesion";
import { motivoBloqueoCuenta } from "../../../lib/estadoCuenta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (chofer/billetera)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (chofer/billetera)");

const supabaseAdmin = createClient(_url, _roleKey);

export async function GET(req: Request) {
  // ── 1. Leer header de identificación ──────────────────────────────────────
  const userId = resolverUsuario(req, CRITICA).userId;
  if (!userId) {
    return NextResponse.json({ error: "No autorizado: falta x-user-id" }, { status: 401 });
  }

  // ── 2. Verificar que el usuario existe y es chofer ─────────────────────────
  const { data: usuario, error: userError } = await supabaseAdmin
    .from("usuarios")
    .select("id, rol, eliminado, estado_aprobacion")
    .eq("id", userId)
    .single();

  if (userError || !usuario) {
    return NextResponse.json({ error: "No autorizado: usuario no encontrado" }, { status: 401 });
  }

  if (usuario.rol !== "chofer") {
    return NextResponse.json({ error: "Prohibido: se requiere rol chofer" }, { status: 403 });
  }
  // Cuenta bloqueada o eliminada: no opera ni lee (bloqueo inmediato, 2026-10-11).
  { const bloqueo = motivoBloqueoCuenta(usuario, "en_curso"); if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 403 }); }

  // ── 3. Leer billetera del chofer ───────────────────────────────────────────
  const { data, error } = await supabaseAdmin
    .from("billetera_chofer")
    .select("*")
    .eq("chofer_id", userId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[chofer/billetera] error leyendo billetera_chofer:", error.message);
    return NextResponse.json({ error: "Error interno al leer billetera" }, { status: 500 });
  }

  return NextResponse.json({ data });
}
