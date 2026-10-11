import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../lib/auth/sesion";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { motivoBloqueoCuenta, cuentaSuspendida } from "../../../lib/estadoCuenta";
import { registrarAuditoria } from "../../../lib/auditoria";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (cargas/cancelar-cliente)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (cargas/cancelar-cliente)");

const supabaseAdmin = createClient(_url, _roleKey);

const ESTADOS_CANCELABLES = ["pendiente", "Chofer asignado", "En camino"];

export async function POST(req: Request) {
  const userId = resolverUsuario(req, CRITICA).userId;
  if (!userId) return NextResponse.json({ error: "No autorizado: falta x-user-id" }, { status: 401 });

  const { data: usuario, error: userError } = await supabaseAdmin
    .from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).single();
  if (userError || !usuario)
    return NextResponse.json({ error: "No autorizado: usuario no encontrado" }, { status: 401 });
  if (usuario.rol !== "cliente")
    return NextResponse.json({ error: "Prohibido: solo clientes pueden cancelar por esta ruta" }, { status: 403 });
  // Cancelar es "en curso": un cliente SUSPENDIDO puede cancelar sus cargas, pero solo con sesión FIRMADA de esa misma
  // cuenta (nunca por el header) y queda auditado. Una cuenta eliminada no.
  const bloqueo = motivoBloqueoCuenta(usuario, "en_curso");
  if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 403 });
  const suspendido = cuentaSuspendida(usuario);
  const sesion = suspendido ? requerirSesion(req) : null;
  if (suspendido && (!sesion?.ok || sesion.userId !== String(userId)))
    return NextResponse.json({ error: "Se requiere una sesión segura: cerrá sesión y volvé a iniciarla." }, { status: 401 });

  let carga_id: unknown;
  try { ({ carga_id } = await req.json()); } catch {
    return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 });
  }
  if (!carga_id) return NextResponse.json({ error: "Falta carga_id" }, { status: 400 });

  const { data: carga, error: cargaError } = await supabaseAdmin
    .from("cargas").select("id, estado, cliente_id, pago_estado").eq("id", carga_id).single();
  if (cargaError || !carga)
    return NextResponse.json({ error: "Carga no encontrada" }, { status: 404 });

  if (String(carga.cliente_id) !== String(userId))
    return NextResponse.json({ error: "Prohibido: este viaje no te pertenece" }, { status: 403 });

  if (!ESTADOS_CANCELABLES.includes(carga.estado))
    return NextResponse.json(
      { error: `No se puede cancelar en estado "${carga.estado}".` },
      { status: 422 },
    );

  const upd: Record<string, unknown> = {
    estado:   "Cancelado por cliente",
    tracking: false,
  };
  if (carga.pago_estado === "pagado") {
    upd.pago_estado = "requiere_revision";
  }

  const { error: updateError } = await supabaseAdmin
    .from("cargas").update(upd).eq("id", carga_id);

  if (updateError) {
    console.error("[cancelar-cliente] error UPDATE:", updateError.message);
    return NextResponse.json({ error: "Error al cancelar el viaje" }, { status: 500 });
  }

  if (suspendido) {
    await registrarAuditoria(supabaseAdmin, {
      usuario_id: String(userId), rol: "cliente", accion: "cancelar_carga", recurso: `carga:${carga.id}`,
      estado_cuenta: usuario.estado_aprobacion ?? null, fuente_sesion: "sesion_firmada",
      detalle: { estado_anterior: carga.estado, pago_estado: carga.pago_estado ?? null },
    });
  }

  return NextResponse.json({ ok: true });
}
