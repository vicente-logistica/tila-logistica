import { autorizarAdmin } from "../adminComisiones.ts";
import { RE_UUID, type ClienteDb } from "./autorizarEmpresa.ts";
import { validarCampos } from "./consultasEmpresa.ts";
import { TIPOS_DOC_DADORA, TIPOS_DOC_TRANSPORTISTA, tiposDocDe, type AlmacenDocumentos } from "./gestionDadora.ts";

/**
 * Verificación ADMINISTRATIVA de empresas (panel admin). Identidad: requerirSesion (sesión firmada, x-user-id ignorado);
 * autorización: autorizarAdmin (rol `admin` en la BASE, no eliminado) — la misma comprobación que la configuración de
 * comisiones. Sirve para dadoras y transportistas.
 *
 * Reglas:
 *   · aprobar   → solo si TODA la documentación obligatoria del tipo está cargada y APROBADA;
 *   · rechazar  → exige motivo;
 *   · suspender → exige motivo; solo desde `aprobada`;
 *   · reactivar → de `suspendida` a `aprobada`.
 */

type Respuesta = { status: number; body: Record<string, unknown> };
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });

/** Documentación obligatoria por tipo: sin ella aprobada y vigente, la empresa no se aprueba. */
export const DOCS_OBLIGATORIOS: Record<string, string[]> = {
  dadora: Object.entries(TIPOS_DOC_DADORA).filter(([, d]) => d.obligatorio).map(([k]) => k),
  transportista: Object.entries(TIPOS_DOC_TRANSPORTISTA).filter(([, d]) => d.obligatorio).map(([k]) => k),
};

const TRANSICIONES: Record<string, { desde: string[]; hacia: string; motivo: boolean }> = {
  aprobar:   { desde: ["pendiente", "rechazada"], hacia: "aprobada",   motivo: false },
  rechazar:  { desde: ["pendiente", "aprobada"],  hacia: "rechazada",  motivo: true },
  suspender: { desde: ["aprobada"],               hacia: "suspendida", motivo: true },
  reactivar: { desde: ["suspendida"],             hacia: "aprobada",   motivo: false },
};

const rechazoAdmin = async (db: ClienteDb, adminId: string | null): Promise<Respuesta | null> => {
  const r = await autorizarAdmin(db, adminId);
  return r ? { status: r.status, body: r.body } : null;
};

export async function procesarListarEmpresasAdmin(db: ClienteDb, adminId: string | null, filtros: { estado?: string | null; tipo?: string | null }): Promise<Respuesta> {
  const r = await rechazoAdmin(db, adminId);
  if (r) return r;
  let q = db.from("empresas").select("id, tipo, cuit, razon_social, nombre_fantasia, estado_verificacion, motivo_verificacion, created_at");
  if (filtros.estado) {
    if (!["pendiente", "aprobada", "rechazada", "suspendida"].includes(filtros.estado)) return falla(400, "Estado inválido");
    q = q.eq("estado_verificacion", filtros.estado);
  }
  if (filtros.tipo) {
    if (!["dadora", "transportista"].includes(filtros.tipo)) return falla(400, "Tipo inválido");
    q = q.eq("tipo", filtros.tipo);
  }
  const e = await q.order("created_at", { ascending: false }).limit(200);
  if (e.error) return falla(500, "Error interno");
  return { status: 200, body: { ok: true, empresas: e.data ?? [] } };
}

export async function procesarDetalleEmpresaAdmin(deps: { db: ClienteDb; almacen: AlmacenDocumentos }, adminId: string | null, empresaId: unknown): Promise<Respuesta> {
  const { db } = deps;
  const r = await rechazoAdmin(db, adminId);
  if (r) return r;
  if (typeof empresaId !== "string" || !RE_UUID.test(empresaId)) return falla(404, "Empresa no encontrada");
  const e = await db.from("empresas").select("*").eq("id", empresaId).maybeSingle();
  if (e.error) return falla(500, "Error interno");
  if (!e.data) return falla(404, "Empresa no encontrada");
  const m = await db.from("empresa_miembros").select("usuario_id, roles, estado, alta_at").eq("empresa_id", empresaId);
  const ids = (m.data ?? []).map((x: { usuario_id: string }) => x.usuario_id);
  const u = ids.length ? await db.from("usuarios").select("id, nombre, email, telefono, rol").in("id", ids) : { data: [] };
  const dep = await db.from("empresa_depositos").select("id, nombre, direccion, activo").eq("empresa_id", empresaId);
  const d = await db.from("documentacion_empresa").select("id, tipo, ruta_archivo, vencimiento, estado_validacion, motivo_rechazo, validado_at").eq("empresa_id", empresaId);
  if (m.error || dep.error || d.error) return falla(500, "Error interno");
  const porId = new Map((u.data ?? []).map((x: { id: string }) => [String(x.id), x]));
  const documentos = [];
  for (const x of d.data ?? []) {
    documentos.push({ ...x, ruta_archivo: undefined, nombre: tiposDocDe(e.data.tipo)[x.tipo]?.nombre ?? x.tipo, url: await deps.almacen.crearUrlDescarga(x.ruta_archivo, 120) });
  }
  return {
    status: 200,
    body: {
      ok: true, empresa: e.data,
      miembros: (m.data ?? []).map((x: { usuario_id: string }) => ({ ...x, usuario: porId.get(String(x.usuario_id)) ?? null })),
      depositos: dep.data ?? [], documentos,
      documentos_obligatorios: DOCS_OBLIGATORIOS[e.data.tipo] ?? [],
    },
  };
}

export async function procesarVerificarEmpresa(db: ClienteDb, adminId: string | null, empresaId: unknown, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const r = await rechazoAdmin(db, adminId);
  if (r) return r;
  if (typeof empresaId !== "string" || !RE_UUID.test(empresaId)) return falla(404, "Empresa no encontrada");
  const v = validarCampos(body, ["accion", "motivo"]);
  if (!v.ok) return falla(400, v.error);
  const accion = String(v.datos.accion ?? "");
  const t = TRANSICIONES[accion];
  if (!t) return falla(400, `Acción inválida (${Object.keys(TRANSICIONES).join(", ")}).`);
  const motivo = typeof v.datos.motivo === "string" ? v.datos.motivo.trim() : "";
  if (t.motivo && (motivo.length < 3 || motivo.length > 500)) return falla(400, "Indicá el motivo (3 a 500 caracteres).");

  const e = await db.from("empresas").select("id, tipo, estado_verificacion").eq("id", empresaId).maybeSingle();
  if (e.error) return falla(500, "Error interno");
  if (!e.data) return falla(404, "Empresa no encontrada");
  if (!t.desde.includes(e.data.estado_verificacion)) return falla(409, `No se puede ${accion} una empresa en estado ${e.data.estado_verificacion}.`);

  if (accion === "aprobar") {
    const obligatorios = DOCS_OBLIGATORIOS[e.data.tipo] ?? [];
    const d = await db.from("documentacion_empresa").select("tipo, estado_validacion, vencimiento").eq("empresa_id", empresaId);
    if (d.error) return falla(500, "Error interno");
    const hoy = ahora.toISOString().slice(0, 10);
    const faltan = obligatorios.filter((tipo) => !(d.data ?? []).some((x: { tipo: string; estado_validacion: string; vencimiento: string | null }) =>
      x.tipo === tipo && x.estado_validacion === "aprobado" && (!x.vencimiento || x.vencimiento >= hoy)));
    if (faltan.length) return falla(409, `Falta aprobar documentación obligatoria: ${faltan.join(", ")}.`);
  }

  // Condición sobre el estado leído: si otro admin lo cambió en el medio, no se pisa.
  const u = await db.from("empresas").update({
    estado_verificacion: t.hacia,
    motivo_verificacion: t.motivo ? motivo : (motivo || null),
    verificada_por: adminId,
    verificada_at: ahora.toISOString(),
  }).eq("id", empresaId).eq("estado_verificacion", e.data.estado_verificacion).select("id, estado_verificacion");
  if (u.error) return falla(500, "Error interno");
  if (!(u.data ?? []).length) return falla(409, "La empresa cambió de estado mientras tanto. Recargá y volvé a intentar.");
  return { status: 200, body: { ok: true, empresa: u.data[0] } };
}

export async function procesarValidarDocumentoAdmin(db: ClienteDb, adminId: string | null, empresaId: unknown, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const r = await rechazoAdmin(db, adminId);
  if (r) return r;
  if (typeof empresaId !== "string" || !RE_UUID.test(empresaId)) return falla(404, "Empresa no encontrada");
  const v = validarCampos(body, ["tipo", "estado", "motivo"]);
  if (!v.ok) return falla(400, v.error);
  const estado = String(v.datos.estado ?? "");
  if (!["aprobado", "rechazado"].includes(estado)) return falla(400, "estado debe ser aprobado o rechazado.");
  const motivo = typeof v.datos.motivo === "string" ? v.datos.motivo.trim() : "";
  if (estado === "rechazado" && (motivo.length < 3 || motivo.length > 500)) return falla(400, "Indicá el motivo del rechazo.");
  const u = await db.from("documentacion_empresa").update({
    estado_validacion: estado, motivo_rechazo: estado === "rechazado" ? motivo : null, validado_por: adminId, validado_at: ahora.toISOString(),
  }).eq("empresa_id", empresaId).eq("tipo", String(v.datos.tipo ?? "")).select("id, tipo, estado_validacion");
  if (u.error) return falla(500, "Error interno");
  if (!(u.data ?? []).length) return falla(404, "Documento no encontrado");
  return { status: 200, body: { ok: true, documento: u.data[0] } };
}

/** Acciones de cuenta (PATCH /api/admin/usuarios/[id]/estado) que dejan al titular sin acceso. */
export const ACCIONES_CUENTA_QUE_SUSPENDEN = ["suspender", "bloquear", "rechazar", "eliminar"];

/**
 * Decisión de negocio (2026-10-10): si TILA suspende (o rechaza / elimina) la cuenta del TITULAR, sus empresas APROBADAS
 * quedan `suspendida` hasta que un administrador lo resuelva desde "Empresas" (reactivar). No se borra nada: ni la empresa,
 * ni sus miembros, documentos o viajes. Reactivar la cuenta NO reactiva la empresa (lo decide el admin).
 * Las empresas pendientes o rechazadas no cambian de estado (no operan transportes; además autorizarEmpresa las deja en
 * solo lectura mientras el titular esté bloqueado). Tolera que las tablas no existan (módulo sin migrar): no falla la
 * suspensión de la cuenta.
 */
export async function suspenderEmpresasDeTitular(db: ClienteDb, titularId: string, adminId: string, accion: string,
  ahora: Date = new Date()): Promise<{ ok: boolean; empresas: string[] }> {
  if (!ACCIONES_CUENTA_QUE_SUSPENDEN.includes(accion) || !RE_UUID.test(titularId)) return { ok: true, empresas: [] };
  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").eq("usuario_id", titularId).eq("estado", "activo");
  if (m.error) return { ok: false, empresas: [] };
  const ids = (m.data ?? [])
    .filter((x: { usuario_id: unknown; roles: unknown }) => String(x.usuario_id) === titularId && Array.isArray(x.roles) && x.roles.includes("titular"))
    .map((x: { empresa_id: string }) => String(x.empresa_id));
  if (!ids.length) return { ok: true, empresas: [] };
  const u = await db.from("empresas").update({
    estado_verificacion: "suspendida",
    motivo_verificacion: "Suspendida por TILA: la cuenta del titular fue suspendida. Un administrador debe revisar la situación.",
    verificada_por: adminId,
    verificada_at: ahora.toISOString(),
  }).in("id", ids).eq("estado_verificacion", "aprobada").select("id");
  if (u.error) return { ok: false, empresas: [] };
  return { ok: true, empresas: (u.data ?? []).map((x: { id: string }) => String(x.id)) };
}
