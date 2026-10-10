import { validarCuit } from "./cuit.ts";
import { usuarioDeSesion, type ClienteDb } from "./autorizarEmpresa.ts";
import { LARGO_MINIMO_PASSWORD_EMPRESA, RE_EMAIL, esDuplicado, type DependenciasRegistro } from "./registroDadora.ts";

/**
 * Alta de EMPRESA TRANSPORTISTA (fase 4). Dos caminos, ambos en el SERVIDOR (service_role):
 *
 *   1. Registro público (`/registro-transportista` → POST /api/empresas/registro-transportista): crea la cuenta del
 *      responsable con rol `empresa` (cuenta que SOLO gestiona empresas: no publica cargas ni conduce), la empresa
 *      PENDIENTE de verificación y su pertenencia de titular. Contraseña con bcrypt, CUIT validado, consentimiento legal.
 *   2. Desde una cuenta existente (POST /api/empresas/transportista, sesión firmada): un CHOFER registra su empresa y
 *      queda como titular; si marca `conduce`, también con el rol `chofer` → administra y maneja con la MISMA cuenta.
 *      Su cuenta de chofer independiente no cambia (sin chofer_contexto sigue siendo independiente, como hoy).
 *
 * La empresa no opera transportes hasta que TILA apruebe su documentación (permisos `despachar` / `conducir` exigen
 * empresa aprobada; ver permisos.ts). Sin transacciones en supabase-js: si un paso falla se COMPENSA en orden inverso.
 */

type Respuesta = { status: number; body: Record<string, unknown>; usuarioId?: string };
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });
const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const largo = (s: string, min: number, max: number) => s.length >= min && s.length <= max;

export const POLITICAS_ACEPTACION = ["chofer", "despachante", "ambos"] as const;
const CAMPOS_EMPRESA = ["cuit", "razon_social", "nombre_fantasia", "contacto_nombre", "telefono", "direccion_fiscal", "politica_aceptacion"] as const;
const CAMPOS_REGISTRO = [...CAMPOS_EMPRESA, "email", "password", "acepta_terminos"] as const;
const CAMPOS_DESDE_CUENTA = [...CAMPOS_EMPRESA, "conduce"] as const;

type DatosTransportista = {
  cuit: string; razon_social: string; nombre_fantasia: string | null; contacto_nombre: string; telefono: string;
  direccion_fiscal: string; politica_aceptacion: string;
};

export function validarDatosEmpresaTransportista(b: Record<string, unknown>): { ok: true; datos: DatosTransportista } | { ok: false; error: string } {
  const cuit = validarCuit(b.cuit);
  if (!cuit.ok) return { ok: false, error: cuit.error };
  const razon_social = texto(b.razon_social);
  if (!largo(razon_social, 2, 200)) return { ok: false, error: "La razón social es obligatoria (2 a 200 caracteres)." };
  const nombre_fantasia = texto(b.nombre_fantasia) || null;
  if (nombre_fantasia && !largo(nombre_fantasia, 1, 200)) return { ok: false, error: "Nombre de fantasía demasiado largo." };
  const contacto_nombre = texto(b.contacto_nombre);
  if (!largo(contacto_nombre, 2, 120)) return { ok: false, error: "Indicá el nombre del responsable o contacto." };
  const telefono = texto(b.telefono);
  if (!largo(telefono, 6, 40)) return { ok: false, error: "El teléfono es obligatorio." };
  const direccion_fiscal = texto(b.direccion_fiscal);
  if (!largo(direccion_fiscal, 3, 300)) return { ok: false, error: "La dirección fiscal es obligatoria." };
  const politica_aceptacion = b.politica_aceptacion === undefined || b.politica_aceptacion === null || b.politica_aceptacion === ""
    ? "ambos" : String(b.politica_aceptacion);
  if (!(POLITICAS_ACEPTACION as readonly string[]).includes(politica_aceptacion)) return { ok: false, error: "Política de aceptación inválida (chofer, despachante o ambos)." };
  return { ok: true, datos: { cuit: cuit.cuit, razon_social, nombre_fantasia, contacto_nombre, telefono, direccion_fiscal, politica_aceptacion } };
}

function camposDesconocidos(b: Record<string, unknown>, permitidos: readonly string[]): string[] {
  return Object.keys(b).filter((k) => !permitidos.includes(k));
}

/** Crea empresa transportista + pertenencia (titular, y chofer si conduce). Compensa si algo falla. */
async function crearEmpresaTransportistaPara(db: ClienteDb, usuarioId: string, d: DatosTransportista, email: string | null, roles: string[]):
  Promise<{ ok: true; empresa: { id: string; razon_social: string; estado_verificacion: string } } | { ok: false; status: number; error: string }> {
  const e = await db.from("empresas").insert([{
    tipo: "transportista", cuit: d.cuit, razon_social: d.razon_social, nombre_fantasia: d.nombre_fantasia,
    direccion_fiscal: d.direccion_fiscal, contacto_nombre: d.contacto_nombre, contacto_telefono: d.telefono,
    contacto_email: email, politica_aceptacion: d.politica_aceptacion, creada_por: usuarioId,
  }]).select("id, razon_social, estado_verificacion").single();
  if (e.error || !e.data) {
    return esDuplicado(e.error)
      ? { ok: false, status: 409, error: "Ya existe una empresa transportista registrada con ese CUIT." }
      : { ok: false, status: 500, error: "No se pudo registrar la empresa." };
  }
  const empresaId = String(e.data.id);
  const m = await db.from("empresa_miembros").insert([{ empresa_id: empresaId, usuario_id: usuarioId, roles, estado: "activo" }]);
  if (m.error) {
    await db.from("empresas").delete().eq("id", empresaId);
    return { ok: false, status: 500, error: "No se pudo registrar la empresa." };
  }
  return { ok: true, empresa: { id: empresaId, razon_social: e.data.razon_social, estado_verificacion: e.data.estado_verificacion ?? "pendiente" } };
}

async function cuitTransportistaUsado(db: ClienteDb, cuit: string): Promise<"si" | "no" | "error"> {
  const r = await db.from("empresas").select("id").eq("cuit", cuit).eq("tipo", "transportista").maybeSingle();
  return r.error ? "error" : r.data ? "si" : "no";
}

/** POST /api/empresas/registro-transportista (público: crea la cuenta del responsable con rol `empresa`). */
export async function procesarRegistroTransportista(deps: DependenciasRegistro, body: unknown): Promise<Respuesta> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return falla(400, "Body inválido");
  const b = body as Record<string, unknown>;
  const desconocidas = camposDesconocidos(b, CAMPOS_REGISTRO);
  if (desconocidas.length) return falla(400, `Campos no permitidos: ${desconocidas.join(", ")}`);

  const d = validarDatosEmpresaTransportista(b);
  if (!d.ok) return falla(400, d.error);
  const email = texto(b.email).toLowerCase();
  if (!RE_EMAIL.test(email) || email.length > 200) return falla(400, "El email no tiene un formato válido.");
  if (typeof b.password !== "string" || b.password.length < LARGO_MINIMO_PASSWORD_EMPRESA || b.password.length > 200) {
    return falla(400, `La contraseña debe tener al menos ${LARGO_MINIMO_PASSWORD_EMPRESA} caracteres.`);
  }
  if (b.acepta_terminos !== true) return falla(400, "Debés aceptar los Términos y Condiciones y la Política de Privacidad.");

  const { db } = deps;
  const yaEmail = await db.from("usuarios").select("id").eq("email", email).maybeSingle();
  if (yaEmail.error) return falla(500, "Error interno");
  if (yaEmail.data) return falla(409, "Ya existe una cuenta con ese email. Si sos chofer de TILA, ingresá y registrá la empresa desde tu cuenta.");
  const usado = await cuitTransportistaUsado(db, d.datos.cuit);
  if (usado === "error") return falla(500, "Error interno");
  if (usado === "si") return falla(409, "Ya existe una empresa transportista registrada con ese CUIT.");

  const hash = await deps.hashPassword(b.password);
  const u = await db.from("usuarios").insert([{
    nombre: d.datos.contacto_nombre, email, password: hash, telefono: d.datos.telefono,
    rol: "empresa", estado_doc: "pendiente_actualizacion", acepta_terminos: true, fecha_aceptacion_terminos: new Date().toISOString(),
  }]).select("id, nombre, email, rol, telefono").single();
  if (u.error || !u.data) {
    return esDuplicado(u.error) ? falla(409, "Ya existe una cuenta con ese email.") : falla(500, "Error al crear la cuenta.");
  }
  const usuarioId = String(u.data.id);
  const borrarUsuario = () => db.from("usuarios").delete().eq("id", usuarioId).eq("email", email);

  const emp = await crearEmpresaTransportistaPara(db, usuarioId, d.datos, email, ["titular"]);
  if (!emp.ok) { await borrarUsuario(); return falla(emp.status, emp.error); }

  const errConsent = await deps.registrarConsentimiento(usuarioId);
  if (errConsent) {
    await db.from("empresa_miembros").delete().eq("empresa_id", emp.empresa.id).eq("usuario_id", usuarioId);
    await db.from("empresas").delete().eq("id", emp.empresa.id);
    await borrarUsuario();
    return falla(500, "No se pudo registrar el consentimiento legal. Intentá de nuevo en unos minutos.");
  }
  return { status: 201, usuarioId, body: { ok: true, usuario: u.data, empresa: emp.empresa } };
}

/**
 * POST /api/empresas/transportista — el usuario de la SESIÓN registra una transportista y queda como titular.
 *   · chofer: puede marcar `conduce` → roles [titular, chofer] (maneja con su misma cuenta);
 *   · cuenta `empresa` o dador (`cliente`): solo titular (no puede conducir con esa cuenta);
 *   · admin: no.
 * Una cuenta puede ser titular de UNA sola transportista (sí puede ser chofer o despachante de otras).
 */
export async function procesarCrearTransportista(db: ClienteDb, userId: string | null, body: unknown): Promise<Respuesta> {
  const s = await usuarioDeSesion(db, userId);
  if (!s.ok) return falla(s.status, s.error);
  if (!["chofer", "empresa", "cliente"].includes(String(s.usuario.rol))) return falla(403, "Esta cuenta no puede registrar empresas.");
  if (!body || typeof body !== "object" || Array.isArray(body)) return falla(400, "Body inválido");
  const b = body as Record<string, unknown>;
  const desconocidas = camposDesconocidos(b, CAMPOS_DESDE_CUENTA);
  if (desconocidas.length) return falla(400, `Campos no permitidos: ${desconocidas.join(", ")}`);
  if (b.conduce !== undefined && typeof b.conduce !== "boolean") return falla(400, "conduce debe ser booleano.");
  const conduce = b.conduce === true;
  if (conduce && s.usuario.rol !== "chofer") return falla(400, "Para manejar con esta cuenta tiene que ser una cuenta de chofer de TILA.");
  const d = validarDatosEmpresaTransportista(b);
  if (!d.ok) return falla(400, d.error);

  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").eq("usuario_id", s.usuario.id);
  if (m.error) return falla(500, "Error interno");
  const titularidades = (m.data ?? []).filter((x: { usuario_id: string; roles: string[]; estado: string }) =>
    String(x.usuario_id) === s.usuario.id && x.estado !== "desvinculado" && Array.isArray(x.roles) && x.roles.includes("titular"));
  if (titularidades.length) {
    const e = await db.from("empresas").select("id, tipo").in("id", titularidades.map((x: { empresa_id: string }) => x.empresa_id));
    if (e.error) return falla(500, "Error interno");
    if ((e.data ?? []).some((x: { tipo: string }) => x.tipo === "transportista")) return falla(409, "Tu cuenta ya es titular de una empresa transportista.");
  }
  const usado = await cuitTransportistaUsado(db, d.datos.cuit);
  if (usado === "error") return falla(500, "Error interno");
  if (usado === "si") return falla(409, "Ya existe una empresa transportista registrada con ese CUIT.");

  const emp = await crearEmpresaTransportistaPara(db, s.usuario.id, d.datos, null, conduce ? ["titular", "chofer"] : ["titular"]);
  if (!emp.ok) return falla(emp.status, emp.error);
  return { status: 201, body: { ok: true, empresa: emp.empresa } };
}
