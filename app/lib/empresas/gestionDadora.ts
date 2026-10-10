import crypto from "node:crypto";
import { autorizarEmpresa, RE_UUID, type ClienteDb } from "./autorizarEmpresa.ts";
import { clienteDeEmpresa, validarCampos } from "./consultasEmpresa.ts";

/**
 * Gestión de la EMPRESA por sus miembros (titular / administrador): datos, depósitos (dadora) y documentación (dadora y,
 * desde la fase 4, transportista: los tipos de documento dependen del tipo de la empresa autorizada).
 * Patrón obligatorio en cada función: userId de requerirSesion → autorizarEmpresa(permiso) → clienteDeEmpresa.
 * Ningún identificador de empresa o usuario se toma del body.
 */

type Respuesta = { status: number; body: Record<string, unknown> };
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });
const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const MAX_DEPOSITOS = 50;

/** Documentación de una empresa dadora. La constancia de CUIT es obligatoria para aprobarla. */
export const TIPOS_DOC_DADORA: Record<string, { nombre: string; obligatorio: boolean; vence: boolean }> = {
  constancia_cuit:         { nombre: "Constancia de inscripción (CUIT)", obligatorio: true,  vence: false },
  estatuto_contrato_social: { nombre: "Estatuto o contrato social",       obligatorio: false, vence: false },
  poder_representante:     { nombre: "Poder del representante",          obligatorio: false, vence: true },
};
/**
 * Documentación de una empresa TRANSPORTISTA (fase 4). Constancia de CUIT e inscripción en el RUTA (Registro Único del
 * Transporte Automotor de cargas, CNRT) son obligatorias para aprobarla: sin aprobación no hay operaciones de transporte.
 */
export const TIPOS_DOC_TRANSPORTISTA: Record<string, { nombre: string; obligatorio: boolean; vence: boolean }> = {
  constancia_cuit:              { nombre: "Constancia de inscripción (CUIT)",              obligatorio: true,  vence: false },
  inscripcion_ruta:             { nombre: "Inscripción en el RUTA (CNRT)",                 obligatorio: true,  vence: true },
  estatuto_contrato_social:     { nombre: "Estatuto o contrato social",                    obligatorio: false, vence: false },
  poder_representante:          { nombre: "Poder del representante",                       obligatorio: false, vence: true },
  seguro_responsabilidad_civil: { nombre: "Seguro de responsabilidad civil de la empresa", obligatorio: false, vence: true },
};

/** Tipos de documento según el tipo de empresa (el tipo sale SIEMPRE de la empresa autorizada, nunca del navegador). */
export function tiposDocDe(tipo: string): Record<string, { nombre: string; obligatorio: boolean; vence: boolean }> {
  return tipo === "transportista" ? TIPOS_DOC_TRANSPORTISTA : tipo === "dadora" ? TIPOS_DOC_DADORA : {};
}
export const EXTENSIONES_DOC = ["pdf", "jpg", "jpeg", "png", "webp"] as const;
export const BUCKET_DOC_EMPRESAS = "documentacion-empresas";

/** Acceso al bucket PRIVADO (lo implementa la ruta con supabase.storage; en tests, un doble). */
export interface AlmacenDocumentos {
  crearUrlSubida(ruta: string): Promise<{ ok: true; url: string; token: string } | { ok: false }>;
  existe(ruta: string): Promise<boolean>;
  crearUrlDescarga(ruta: string, segundos: number): Promise<string | null>;
}

const CAMPOS_EMPRESA_PUBLICOS = "id, tipo, cuit, razon_social, nombre_fantasia, direccion_fiscal, contacto_nombre, contacto_telefono, contacto_email, estado_verificacion, motivo_verificacion, verificada_at, politica_aceptacion, created_at";

// ── Datos de la empresa ────────────────────────────────────────────────────────────────────────────────────────────────
export async function procesarVerEmpresa(db: ClienteDb, userId: string | null, empresaId: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "ver_empresa");
  if (!a.ok) return falla(a.status, a.error);
  const c = clienteDeEmpresa(db, a.empresa);
  const e = await c.select("empresas", CAMPOS_EMPRESA_PUBLICOS).maybeSingle();
  if (e.error || !e.data) return falla(500, "Error interno");
  const dep = a.permisos.has("gestionar_depositos") || a.permisos.has("publicar_cargas")
    ? await c.select("empresa_depositos", "id, nombre, direccion, activo").eq("activo", true)
    : { data: [], error: null };
  if (dep.error) return falla(500, "Error interno");
  return { status: 200, body: { ok: true, empresa: e.data, roles: a.roles, permisos: [...a.permisos], depositos: dep.data ?? [] } };
}

const CAMPOS_EDITABLES = ["razon_social", "nombre_fantasia", "direccion_fiscal", "contacto_nombre", "contacto_telefono", "contacto_email"] as const;

/**
 * Edita datos. El CUIT NO se edita. Cambiar la razón social de una empresa aprobada la vuelve a `pendiente`.
 * `politica_aceptacion` (quién acepta cargas: chofer / despachante / ambos) solo existe para transportistas y exige el
 * permiso `configurar_politica` (titular).
 */
export async function procesarEditarEmpresa(db: ClienteDb, userId: string | null, empresaId: unknown, body: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "editar_empresa");
  if (!a.ok) return falla(a.status, a.error);
  if (body && typeof body === "object" && "cuit" in (body as object)) return falla(400, "El CUIT no se puede modificar. Contactá a soporte.");
  const v = validarCampos(body, [...CAMPOS_EDITABLES, "politica_aceptacion"]);
  if (!v.ok) return falla(400, v.error);
  const cambios: Record<string, unknown> = {};
  if ("politica_aceptacion" in v.datos) {
    if (a.empresa.tipo !== "transportista") return falla(400, "La política de aceptación solo aplica a empresas transportistas.");
    if (!a.permisos.has("configurar_politica")) return falla(403, "Solo el titular puede cambiar quién acepta cargas.");
    if (!["chofer", "despachante", "ambos"].includes(String(v.datos.politica_aceptacion))) return falla(400, "Política inválida (chofer, despachante o ambos).");
    cambios.politica_aceptacion = v.datos.politica_aceptacion;
  }
  for (const k of CAMPOS_EDITABLES) {
    if (!(k in v.datos)) continue;
    const t = texto(v.datos[k]);
    if (k === "razon_social" && (t.length < 2 || t.length > 200)) return falla(400, "La razón social debe tener entre 2 y 200 caracteres.");
    if (k === "contacto_email" && t && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return falla(400, "Email de contacto inválido.");
    if (t.length > 300) return falla(400, `${k} demasiado largo.`);
    cambios[k] = t || null;
  }
  if (!Object.keys(cambios).length) return falla(400, "Nada para actualizar.");
  const c = clienteDeEmpresa(db, a.empresa);
  if ("razon_social" in cambios && cambios.razon_social !== a.empresa.razon_social && a.empresa.estado_verificacion === "aprobada") {
    cambios.estado_verificacion = "pendiente";
    cambios.motivo_verificacion = "Cambio de razón social: requiere nueva verificación.";
  }
  const r = await c.update("empresas", cambios);
  if (r.error) return falla(500, "Error interno");
  return procesarVerEmpresa(db, a.userId, a.empresa.id);
}

// ── Depósitos ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function procesarListarDepositos(db: ClienteDb, userId: string | null, empresaId: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "publicar_cargas");
  if (!a.ok) return falla(a.status, a.error);
  const r = await clienteDeEmpresa(db, a.empresa).select("empresa_depositos", "id, nombre, direccion, activo").eq("activo", true);
  if (r.error) return falla(500, "Error interno");
  return { status: 200, body: { ok: true, depositos: r.data ?? [] } };
}

function validarDeposito(body: unknown, parcial: boolean): { ok: true; datos: Record<string, unknown> } | { ok: false; error: string } {
  const v = validarCampos(body, parcial ? ["nombre", "direccion", "activo"] : ["nombre", "direccion"]);
  if (!v.ok) return v;
  const datos: Record<string, unknown> = {};
  if ("nombre" in v.datos || !parcial) {
    const n = texto(v.datos.nombre);
    if (n.length < 1 || n.length > 120) return { ok: false, error: "Nombre del depósito: 1 a 120 caracteres." };
    datos.nombre = n;
  }
  if ("direccion" in v.datos || !parcial) {
    const d = texto(v.datos.direccion);
    if (d.length < 3 || d.length > 300) return { ok: false, error: "Dirección del depósito: 3 a 300 caracteres." };
    datos.direccion = d;
  }
  if ("activo" in v.datos) {
    if (typeof v.datos.activo !== "boolean") return { ok: false, error: "activo debe ser booleano." };
    datos.activo = v.datos.activo;
  }
  if (!Object.keys(datos).length) return { ok: false, error: "Nada para actualizar." };
  return { ok: true, datos };
}

export async function procesarCrearDeposito(db: ClienteDb, userId: string | null, empresaId: unknown, body: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_depositos");
  if (!a.ok) return falla(a.status, a.error);
  const v = validarDeposito(body, false);
  if (!v.ok) return falla(400, v.error);
  const c = clienteDeEmpresa(db, a.empresa);
  const n = await c.select("empresa_depositos", "id").eq("activo", true);
  if (n.error) return falla(500, "Error interno");
  if ((n.data ?? []).length >= MAX_DEPOSITOS) return falla(400, `Máximo ${MAX_DEPOSITOS} depósitos activos.`);
  const r = await c.insert("empresa_depositos", { ...v.datos, activo: true });
  if (r.error) return falla(500, "Error interno");
  return procesarListarDepositos(db, a.userId, a.empresa.id).then((x) => ({ ...x, status: x.status === 200 ? 201 : x.status }));
}

/** Edita o desactiva (activo=false) un depósito. No hay borrado físico: las cargas viejas siguen siendo legibles. */
export async function procesarEditarDeposito(db: ClienteDb, userId: string | null, empresaId: unknown, depositoId: unknown, body: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_depositos");
  if (!a.ok) return falla(a.status, a.error);
  if (typeof depositoId !== "string" || !RE_UUID.test(depositoId)) return falla(404, "Depósito no encontrado");
  const v = validarDeposito(body, true);
  if (!v.ok) return falla(400, v.error);
  const c = clienteDeEmpresa(db, a.empresa);
  const r = await c.update("empresa_depositos", v.datos).eq("id", depositoId).select("id");
  if (r.error) return falla(500, "Error interno");
  if (!(r.data ?? []).length) return falla(404, "Depósito no encontrado"); // de otra empresa o inexistente: misma respuesta
  return procesarListarDepositos(db, a.userId, a.empresa.id);
}

// ── Documentación (bucket PRIVADO; solo URLs firmadas de corta duración) ─────────────────────────────────────────────────
const RE_RUTA_DOC = /^[0-9a-f-]{36}\/[a-z0-9_]{2,60}\/[0-9a-f-]{36}\.(pdf|jpg|jpeg|png|webp)$/;

export async function procesarSolicitarSubida(deps: { db: ClienteDb; almacen: AlmacenDocumentos }, userId: string | null, empresaId: unknown, body: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(deps.db, userId, empresaId, "gestionar_documentacion");
  if (!a.ok) return falla(a.status, a.error);
  const v = validarCampos(body, ["tipo", "extension"]);
  if (!v.ok) return falla(400, v.error);
  const tipo = texto(v.datos.tipo);
  if (!tiposDocDe(a.empresa.tipo)[tipo]) return falla(400, "Tipo de documento inválido.");
  const ext = texto(v.datos.extension).toLowerCase();
  if (!(EXTENSIONES_DOC as readonly string[]).includes(ext)) return falla(400, `Formato no admitido (${EXTENSIONES_DOC.join(", ")}).`);
  // La ruta la arma el servidor: carpeta de ESTA empresa + nombre aleatorio (no adivinable).
  const ruta = `${a.empresa.id}/${tipo}/${crypto.randomUUID()}.${ext}`;
  const s = await deps.almacen.crearUrlSubida(ruta);
  if (!s.ok) return falla(500, "No se pudo preparar la subida.");
  return { status: 200, body: { ok: true, ruta, url: s.url, token: s.token } };
}

export async function procesarConfirmarDocumento(deps: { db: ClienteDb; almacen: AlmacenDocumentos }, userId: string | null, empresaId: unknown, body: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(deps.db, userId, empresaId, "gestionar_documentacion");
  if (!a.ok) return falla(a.status, a.error);
  const v = validarCampos(body, ["tipo", "ruta", "vencimiento"]);
  if (!v.ok) return falla(400, v.error);
  const tipo = texto(v.datos.tipo);
  const def = tiposDocDe(a.empresa.tipo)[tipo];
  if (!def) return falla(400, "Tipo de documento inválido.");
  const ruta = texto(v.datos.ruta);
  // La ruta tiene que ser de ESTA empresa y de ESTE tipo (no se puede "reclamar" un archivo ajeno).
  if (!RE_RUTA_DOC.test(ruta) || !ruta.startsWith(`${a.empresa.id}/${tipo}/`)) return falla(400, "Ruta de archivo inválida.");
  let vencimiento: string | null = null;
  if (v.datos.vencimiento !== undefined && v.datos.vencimiento !== null && v.datos.vencimiento !== "") {
    const f = texto(v.datos.vencimiento);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || Number.isNaN(Date.parse(f))) return falla(400, "Vencimiento inválido (AAAA-MM-DD).");
    vencimiento = f;
  }
  if (def.vence && !vencimiento) return falla(400, "Este documento requiere fecha de vencimiento.");
  if (!(await deps.almacen.existe(ruta))) return falla(400, "El archivo no se subió todavía.");

  const c = clienteDeEmpresa(deps.db, a.empresa);
  const ex = await c.select("documentacion_empresa", "id").eq("tipo", tipo).maybeSingle();
  if (ex.error) return falla(500, "Error interno");
  const fila = { tipo, ruta_archivo: ruta, vencimiento, estado_validacion: "pendiente", motivo_rechazo: null, validado_por: null, validado_at: null };
  const r = ex.data ? await c.update("documentacion_empresa", fila).eq("id", ex.data.id) : await c.insert("documentacion_empresa", fila);
  if (r.error) return falla(500, "Error interno");
  return procesarListarDocumentos(deps, a.userId, a.empresa.id);
}

/** Lista la documentación propia con URL de descarga firmada (60 s). Nunca expone URLs públicas. */
export async function procesarListarDocumentos(deps: { db: ClienteDb; almacen: AlmacenDocumentos }, userId: string | null, empresaId: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(deps.db, userId, empresaId, "gestionar_documentacion");
  if (!a.ok) return falla(a.status, a.error);
  const r = await clienteDeEmpresa(deps.db, a.empresa).select("documentacion_empresa", "id, tipo, ruta_archivo, vencimiento, estado_validacion, motivo_rechazo, validado_at");
  if (r.error) return falla(500, "Error interno");
  const tipos = tiposDocDe(a.empresa.tipo);
  const documentos = [];
  for (const d of r.data ?? []) {
    const url = await deps.almacen.crearUrlDescarga(d.ruta_archivo, 60);
    documentos.push({ id: d.id, tipo: d.tipo, nombre: tipos[d.tipo]?.nombre ?? d.tipo, vencimiento: d.vencimiento,
      estado_validacion: d.estado_validacion, motivo_rechazo: d.motivo_rechazo, validado_at: d.validado_at, url });
  }
  return { status: 200, body: { ok: true, tipos, documentos } };
}
