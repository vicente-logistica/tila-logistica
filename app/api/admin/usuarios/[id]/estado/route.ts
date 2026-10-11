import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../../../lib/auth/sesion";
import { suspenderEmpresasDeTitular } from "../../../../../lib/empresas/adminEmpresas";
import { registrarAuditoria } from "../../../../../lib/auditoria";
import { ESTADOS_EN_CURSO } from "../../../../../lib/liberarViaje";
import { motivoBloqueoCuenta } from "../../../../../lib/estadoCuenta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL (admin/usuarios/[id]/estado)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY (admin/usuarios/[id]/estado)");

const supabaseAdmin = createClient(_url, _roleKey);

type Accion =
  | "eliminar" | "restaurar"
  | "aprobar" | "rechazar" | "suspender" | "bloquear" | "reactivar"
  | "doc_completa" | "doc_pendiente" | "doc_vencida";

const ACCIONES_PERMITIDAS: Accion[] = [
  "eliminar", "restaurar",
  "aprobar", "rechazar", "suspender", "bloquear", "reactivar",
  "doc_completa", "doc_pendiente", "doc_vencida",
];

const ACCION_A_UPDATE: Record<Accion, Record<string, unknown>> = {
  // ── Estado de cuenta ──────────────────────────────────────────────────────
  eliminar:      { eliminado: true },
  restaurar:     { eliminado: false },
  aprobar:       { estado_aprobacion: "aprobado" },
  rechazar:      { estado_aprobacion: "rechazado" },
  // Suspender: no inicia nada nuevo, pero termina lo que ya tiene en curso. Bloquear (fraude, riesgo grave, disposición
  // legal): corta también lo que está en curso; el admin libera sus viajes (POST /api/admin/cargas/liberar): antes del retiro
  // vuelven a disponibles, con la carga retirada pasan a "Incidencia" y se reasignan con transbordo supervisado.
  suspender:     { estado_aprobacion: "suspendido", online: false },
  bloquear:      { estado_aprobacion: "bloqueado", online: false },
  reactivar:     { estado_aprobacion: "aprobado" },
  // ── Estado documental (independiente del estado de cuenta) ────────────────
  doc_completa:  { estado_doc: "completa" },
  doc_pendiente: { estado_doc: "pendiente_actualizacion" },
  doc_vencida:   { estado_doc: "vencida" },
};

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: targetId } = await params;

  // ── 1. Verificar caller ────────────────────────────────────────────────────
  // Igual que GET /api/admin/usuarios: sigue TILA_AUTH_MODE (legacy = el header de siempre; strict = solo sesión firmada).
  const callerId = resolverUsuario(req, CRITICA).userId;
  if (!callerId) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const { data: caller } = await supabaseAdmin
    .from("usuarios")
    .select("id, rol, eliminado, estado_aprobacion")
    .eq("id", callerId)
    .maybeSingle();

  if (!caller || caller.rol !== "admin") {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 });
  }
  // Cuenta bloqueada o eliminada: no opera ni lee (bloqueo inmediato, 2026-10-11).
  { const bloqueo = motivoBloqueoCuenta(caller, "en_curso"); if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 403 }); }

  // ── 2. Leer y validar acción ───────────────────────────────────────────────
  let body: any;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 });
  }

  const { accion } = body ?? {};
  const motivo = typeof body?.motivo === "string" ? body.motivo.trim() : "";
  if (!accion || !ACCIONES_PERMITIDAS.includes(accion as Accion)) {
    return NextResponse.json(
      { error: `Acción inválida. Permitidas: ${ACCIONES_PERMITIDAS.join(", ")}` },
      { status: 400 }
    );
  }

  if (accion === "bloquear" && (motivo.length < 3 || motivo.length > 300)) {
    return NextResponse.json({ error: "El bloqueo inmediato exige un motivo (fraude, riesgo grave o disposición legal)." }, { status: 400 });
  }

  // ── 3. Verificar que el usuario target exista ──────────────────────────────
  const { data: target } = await supabaseAdmin
    .from("usuarios")
    .select("id, rol, eliminado, estado_aprobacion")
    .eq("id", targetId)
    .maybeSingle();

  if (!target) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });

  // ── 4. Guardia: no eliminar el último admin ────────────────────────────────
  if (accion === "eliminar" && target.rol === "admin") {
    const { count } = await supabaseAdmin
      .from("usuarios")
      .select("id", { count: "exact", head: true })
      .eq("rol", "admin")
      .eq("eliminado", false);

    if ((count ?? 0) <= 1) {
      return NextResponse.json(
        { error: "No podés eliminar al único administrador activo" },
        { status: 409 }
      );
    }
  }

  // ── 5. Aplicar actualización ───────────────────────────────────────────────
  const updateData = ACCION_A_UPDATE[accion as Accion];

  const { error } = await supabaseAdmin
    .from("usuarios")
    .update(updateData)
    .eq("id", targetId);

  if (error) {
    console.error("[admin/usuarios/[id]/estado] ❌ error UPDATE:", error.message);
    return NextResponse.json({ error: "Error al actualizar estado" }, { status: 500 });
  }

  // Viajes que el chofer tiene EN CURSO: con "suspender" los termina; con "bloquear" el admin debe reasignarlos.
  let viajesEnCurso: number[] = [];
  if (target.rol === "chofer" && (accion === "suspender" || accion === "bloquear")) {
    const { data: vs } = await supabaseAdmin.from("cargas").select("id").eq("chofer_id", targetId).in("estado", [...ESTADOS_EN_CURSO]);
    viajesEnCurso = (vs ?? []).map((v: { id: number }) => v.id);
  }

  // Supervisión: todo cambio de estado de cuenta queda auditado (quién, a quién, antes/después, motivo). No borra nada.
  if (!accion.startsWith("doc_")) {
    await registrarAuditoria(supabaseAdmin, {
      usuario_id: String(caller.id), rol: "admin", accion: `cuenta_${accion}`, recurso: `usuario:${targetId}`,
      estado_cuenta: target.estado_aprobacion ?? null, fuente_sesion: resolverUsuario(req, CRITICA).fuente ?? null,
      detalle: { rol_objetivo: target.rol, motivo: motivo || null, viajes_en_curso: viajesEnCurso },
    });
  }

  // Titular suspendido/rechazado/eliminado → sus empresas aprobadas quedan suspendidas hasta que un admin lo resuelva
  // (decisión de negocio 2026-10-10). No borra nada. Si falla (p. ej. módulo sin migrar), la suspensión de la cuenta vale
  // igual y autorizarEmpresa ya las trata como suspendidas.
  const emp = await suspenderEmpresasDeTitular(supabaseAdmin, targetId, String(caller.id), accion);
  if (!emp.ok) console.warn("[admin/usuarios/[id]/estado] no se pudieron marcar las empresas del titular:", targetId);

  console.log("[admin/usuarios/[id]/estado] ✅ accion:", accion, "| target:", targetId, "| empresas suspendidas:", emp.empresas.length);
  return NextResponse.json({ ok: true, empresas_suspendidas: emp.empresas, viajes_en_curso: viajesEnCurso });
}
