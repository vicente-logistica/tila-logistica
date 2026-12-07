import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario } from "../../../lib/auth/sesion";
import { motivoChatCuenta } from "../../../lib/chatCuenta";
import { registrarAuditoria } from "../../../lib/auditoria";
import { motivoEnvioBloqueado } from "../../../lib/moderacion/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (chat/mensaje)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (chat/mensaje)");

const supabaseAdmin = createClient(_url, _roleKey);

const TIPOS_VALIDOS = ["viaje", "soporte_cliente", "soporte_chofer"] as const;
type TipoChat = typeof TIPOS_VALIDOS[number];

export async function POST(req: Request) {
  // ── 1. Leer x-user-id ────────────────────────────────────────────────────────
  const userId = resolverUsuario(req).userId;
  if (!userId) {
    return NextResponse.json({ error: "No autorizado: falta x-user-id" }, { status: 401 });
  }

  // ── 2-3. Verificar usuario en BD ─────────────────────────────────────────────
  const { data: usuario, error: userError } = await supabaseAdmin
    .from("usuarios")
    .select("id, rol, nombre, eliminado, estado_aprobacion")
    .eq("id", userId)
    .single();

  if (userError || !usuario) {
    return NextResponse.json({ error: "No autorizado: usuario no encontrado" }, { status: 401 });
  }

  // ── 4. Leer body ──────────────────────────────────────────────────────────────
  let viaje_id: string | undefined;
  let tipo_chat: string | undefined;
  let mensaje: string | undefined;

  try {
    const body = await req.json();
    viaje_id  = body?.viaje_id  !== undefined ? String(body.viaje_id)  : undefined;
    tipo_chat = body?.tipo_chat !== undefined ? String(body.tipo_chat) : undefined;
    mensaje   = body?.mensaje   !== undefined ? String(body.mensaje)   : undefined;
  } catch {
    return NextResponse.json({ error: "Body inválido" }, { status: 400 });
  }

  if (!viaje_id || !tipo_chat || !mensaje?.trim()) {
    return NextResponse.json(
      { error: "Faltan campos obligatorios: viaje_id, tipo_chat, mensaje" },
      { status: 400 },
    );
  }

  // ── 5. Validar tipo_chat ──────────────────────────────────────────────────────
  if (!(TIPOS_VALIDOS as readonly string[]).includes(tipo_chat)) {
    return NextResponse.json(
      { error: `tipo_chat inválido. Valores permitidos: ${TIPOS_VALIDOS.join(", ")}` },
      { status: 400 },
    );
  }

  const tipoValidado = tipo_chat as TipoChat;

  // ── 6. Buscar carga ───────────────────────────────────────────────────────────
  const { data: carga, error: cargaError } = await supabaseAdmin
    .from("cargas")
    .select("id, cliente_id, chofer_id, estado")
    .eq("id", viaje_id)
    .single();

  if (cargaError || !carga) {
    return NextResponse.json({ error: "Carga no encontrada" }, { status: 404 });
  }

  // ── 7. Validar permiso según tipo_chat ────────────────────────────────────────
  const esAdmin   = usuario.rol === "admin";
  const esCliente = usuario.id  === carga.cliente_id;
  const esChofer  = usuario.id  === carga.chofer_id;

  let permitido = false;

  if (tipoValidado === "viaje") {
    permitido = esCliente || esChofer || esAdmin;
  } else if (tipoValidado === "soporte_cliente") {
    permitido = esCliente || esAdmin;
  } else if (tipoValidado === "soporte_chofer") {
    permitido = esChofer || esAdmin;
  }

  if (!permitido) {
    return NextResponse.json(
      { error: "Prohibido: no tenés permiso para escribir en este canal" },
      { status: 403 },
    );
  }

  // ── 7b. Estado de la cuenta (decisión 2026-10-11) ──────────────────────────
  // Cuenta suspendida: no inicia conversaciones nuevas; solo escribe sobre un viaje EN CURSO del que es parte, y queda
  // auditado (supervisión del admin). Bloqueada o eliminada: no escribe.
  const motivoChat = motivoChatCuenta(usuario, carga);
  if (motivoChat) return NextResponse.json({ error: motivoChat }, { status: 403 });
  if (usuario.estado_aprobacion === "suspendido" && usuario.rol !== "admin") {
    await registrarAuditoria(supabaseAdmin, {
      usuario_id: String(usuario.id), rol: usuario.rol, accion: "chat_mensaje", recurso: `carga:${carga.id}`,
      estado_cuenta: usuario.estado_aprobacion, fuente_sesion: resolverUsuario(req).fuente ?? null,
      detalle: { tipo_chat: tipoValidado, estado_viaje: carga.estado, largo: mensaje.trim().length },
    });
  }

  // ── 7c. Bloqueo entre usuarios (moderación UGC): en el chat del viaje nadie escribe a quien lo bloqueó ni a quien bloqueó.
  const motivoBloqueo = await motivoEnvioBloqueado(supabaseAdmin, { id: String(usuario.id), rol: String(usuario.rol) }, carga, tipoValidado);
  if (motivoBloqueo) return NextResponse.json({ error: motivoBloqueo }, { status: 403 });

  // ── 8. Insertar — remitente_rol y remitente_nombre siempre desde la BD ────────
  const { error: insertError } = await supabaseAdmin
    .from("mensajes_viaje")
    .insert([{
      viaje_id:         Number(viaje_id),
      remitente_id:     usuario.id,
      remitente_rol:    usuario.rol,
      remitente_nombre: usuario.nombre,
      mensaje:          mensaje.trim(),
      leido:            false,
      tipo_chat:        tipoValidado,
    }]);

  if (insertError) {
    console.error("[chat/mensaje] error insertando:", insertError.message);
    return NextResponse.json({ error: "Error interno al enviar mensaje" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
