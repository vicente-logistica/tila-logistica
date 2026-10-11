import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario } from "../../../lib/auth/sesion";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { motivoBloqueoCuenta, cuentaSuspendida } from "../../../lib/estadoCuenta";
import { registrarAuditoria } from "../../../lib/auditoria";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (cargas/historial-cliente)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (cargas/historial-cliente)");

const supabaseAdmin = createClient(_url, _roleKey);

export async function GET(req: Request) {
  // ── 1. Leer x-user-id ────────────────────────────────────────────────────
  const userId = resolverUsuario(req).userId;
  if (!userId) {
    return NextResponse.json({ error: "missing x-user-id" }, { status: 401 });
  }

  // ── 2. Verificar usuario en BD ────────────────────────────────────────────
  const { data: usuario, error: userError } = await supabaseAdmin
    .from("usuarios")
    .select("id, rol, eliminado, estado_aprobacion")
    .eq("id", userId)
    .single();

  if (userError || !usuario) {
    return NextResponse.json({ error: "No autorizado: usuario no encontrado" }, { status: 401 });
  }

  if (usuario.rol !== "cliente") {
    return NextResponse.json({ error: "Prohibido: solo clientes pueden acceder a esta ruta" }, { status: 403 });
  }

  // Consultar el historial es "en curso": un cliente SUSPENDIDO puede verlo solo con sesión FIRMADA de su cuenta, y queda
  // auditado. Una cuenta eliminada no.
  const bloqueo = motivoBloqueoCuenta(usuario, "en_curso");
  if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 403 });
  if (cuentaSuspendida(usuario)) {
    const sesion = requerirSesion(req);
    if (!sesion.ok || sesion.userId !== String(userId)) {
      return NextResponse.json({ error: "Se requiere una sesión segura: cerrá sesión y volvé a iniciarla." }, { status: 401 });
    }
    await registrarAuditoria(supabaseAdmin, {
      usuario_id: String(userId), rol: "cliente", accion: "ver_historial", recurso: "cargas",
      estado_cuenta: usuario.estado_aprobacion ?? null, fuente_sesion: "sesion_firmada",
    });
  }

  // ── 3. Consultar cargas del cliente ───────────────────────────────────────
  const { data, error } = await supabaseAdmin
    .from("cargas")
    .select("*")
    .eq("cliente_id", userId)
    .or("oculto_cliente.is.null,oculto_cliente.eq.false")
    .order("created_at", { ascending: false });
  if (error) {
    console.error("[cargas/historial-cliente] error SELECT:", error.message);
    return NextResponse.json({ error: "Error al obtener cargas" }, { status: 500 });
  }

  return NextResponse.json({ cargas: data ?? [] });
}
