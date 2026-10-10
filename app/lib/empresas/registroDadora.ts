import { validarCuit } from "./cuit.ts";
import { usuarioDeSesion, type ClienteDb } from "./autorizarEmpresa.ts";

/**
 * Alta de EMPRESA DADORA DE CARGAS — versión modernizada del formulario histórico del commit d19b4b2
 * (CUIT, razón social, responsable, teléfono, email, contraseña, dirección fiscal, depósito principal).
 *
 * Diferencias con el original (que insertaba directo con la clave anon y la contraseña en texto plano):
 *   · todo ocurre en el SERVIDOR con service_role; el rol y el estado los fija el servidor;
 *   · la contraseña se guarda con bcrypt; el CUIT se valida (dígito verificador) y no puede repetirse para dadoras;
 *   · se registran los consentimientos legales (términos y privacidad, como el alta de particular);
 *   · los datos de la empresa van a `empresas` / `empresa_miembros` / `empresa_depositos`, no a columnas de `usuarios`.
 *
 * La cuenta del responsable es una cuenta de dador (`rol = cliente`), así que usa el mismo /panel-cliente y /publicar.
 * El alta de particular (/registro-cliente → /api/usuarios/registro-cliente) NO cambia.
 *
 * Sin transacciones en supabase-js: si un paso falla, se COMPENSA borrando lo creado en orden inverso. Las
 * restricciones únicas de la base (email de usuarios, CUIT+tipo de empresas) resuelven las carreras.
 */

export const LARGO_MINIMO_PASSWORD_EMPRESA = 8;
export const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface DependenciasRegistro {
  db: ClienteDb;
  hashPassword: (password: string) => Promise<string>;
  /** Registra términos y privacidad para el usuario; devuelve null si salió bien o el mensaje de error. */
  registrarConsentimiento: (usuarioId: string) => Promise<string | null>;
}

type Respuesta = { status: number; body: Record<string, unknown>; usuarioId?: string };
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });

const CAMPOS_REGISTRO = [
  "cuit", "razon_social", "nombre_fantasia", "contacto_nombre", "telefono", "email", "password",
  "direccion_fiscal", "deposito_nombre", "deposito_direccion", "acepta_terminos",
] as const;

const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const largo = (s: string, min: number, max: number) => s.length >= min && s.length <= max;

/** Datos de empresa comunes al alta y a "convertir mi cuenta en empresa". */
export function validarDatosEmpresaDadora(b: Record<string, unknown>):
  { ok: true; datos: { cuit: string; razon_social: string; nombre_fantasia: string | null; contacto_nombre: string; telefono: string; direccion_fiscal: string; deposito_nombre: string; deposito_direccion: string } }
  | { ok: false; error: string } {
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
  const deposito_direccion = texto(b.deposito_direccion);
  if (!largo(deposito_direccion, 3, 300)) return { ok: false, error: "Indicá el depósito o punto de carga principal." };
  const deposito_nombre = texto(b.deposito_nombre) || "Depósito principal";
  if (!largo(deposito_nombre, 1, 120)) return { ok: false, error: "Nombre de depósito demasiado largo." };
  return { ok: true, datos: { cuit: cuit.cuit, razon_social, nombre_fantasia, contacto_nombre, telefono, direccion_fiscal, deposito_nombre, deposito_direccion } };
}

export const esDuplicado = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === "23505" || /duplicate key|unique/i.test(String(e.message ?? "")));

/** Crea empresa + pertenencia de titular + depósito para un usuario YA existente. Compensa si algo falla. */
async function crearEmpresaDadoraPara(db: ClienteDb, usuarioId: string, d: ReturnType<typeof validarDatosEmpresaDadora> & { ok: true }, email: string | null):
  Promise<{ ok: true; empresa: { id: string; razon_social: string; estado_verificacion: string } } | { ok: false; status: number; error: string }> {
  const e = await db.from("empresas").insert([{
    tipo: "dadora", cuit: d.datos.cuit, razon_social: d.datos.razon_social, nombre_fantasia: d.datos.nombre_fantasia,
    direccion_fiscal: d.datos.direccion_fiscal, contacto_nombre: d.datos.contacto_nombre, contacto_telefono: d.datos.telefono,
    contacto_email: email, creada_por: usuarioId,
  }]).select("id, razon_social, estado_verificacion").single();
  if (e.error || !e.data) {
    return esDuplicado(e.error)
      ? { ok: false, status: 409, error: "Ya existe una empresa dadora registrada con ese CUIT." }
      : { ok: false, status: 500, error: "No se pudo registrar la empresa." };
  }
  const empresaId = String(e.data.id);
  const m = await db.from("empresa_miembros").insert([{ empresa_id: empresaId, usuario_id: usuarioId, roles: ["titular"], estado: "activo" }]);
  if (m.error) {
    await db.from("empresas").delete().eq("id", empresaId);
    return { ok: false, status: 500, error: "No se pudo registrar la empresa." };
  }
  const dep = await db.from("empresa_depositos").insert([{ empresa_id: empresaId, nombre: d.datos.deposito_nombre, direccion: d.datos.deposito_direccion, activo: true }]);
  if (dep.error) {
    await db.from("empresa_miembros").delete().eq("empresa_id", empresaId).eq("usuario_id", usuarioId);
    await db.from("empresas").delete().eq("id", empresaId);
    return { ok: false, status: 500, error: "No se pudo registrar la empresa." };
  }
  return { ok: true, empresa: { id: empresaId, razon_social: e.data.razon_social, estado_verificacion: e.data.estado_verificacion ?? "pendiente" } };
}

/** POST /api/empresas/registro-dadora (público: crea la cuenta). */
export async function procesarRegistroDadora(deps: DependenciasRegistro, body: unknown): Promise<Respuesta> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return falla(400, "Body inválido");
  const b = body as Record<string, unknown>;
  const desconocidas = Object.keys(b).filter((k) => !(CAMPOS_REGISTRO as readonly string[]).includes(k));
  if (desconocidas.length) return falla(400, `Campos no permitidos: ${desconocidas.join(", ")}`);

  const d = validarDatosEmpresaDadora(b);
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
  if (yaEmail.data) return falla(409, "Ya existe una cuenta con ese email.");
  const yaCuit = await db.from("empresas").select("id").eq("cuit", d.datos.cuit).eq("tipo", "dadora").maybeSingle();
  if (yaCuit.error) return falla(500, "Error interno");
  if (yaCuit.data) return falla(409, "Ya existe una empresa dadora registrada con ese CUIT.");

  const hash = await deps.hashPassword(b.password);
  const u = await db.from("usuarios").insert([{
    nombre: d.datos.razon_social, email, password: hash, telefono: d.datos.telefono,
    rol: "cliente", estado_doc: "pendiente_actualizacion", acepta_terminos: true, fecha_aceptacion_terminos: new Date().toISOString(),
  }]).select("id, nombre, email, rol, telefono").single();
  if (u.error || !u.data) {
    return esDuplicado(u.error) ? falla(409, "Ya existe una cuenta con ese email.") : falla(500, "Error al crear la cuenta.");
  }
  const usuarioId = String(u.data.id);
  const borrarUsuario = () => db.from("usuarios").delete().eq("id", usuarioId).eq("email", email);

  const emp = await crearEmpresaDadoraPara(db, usuarioId, d, email);
  if (!emp.ok) { await borrarUsuario(); return falla(emp.status, emp.error); }

  const errConsent = await deps.registrarConsentimiento(usuarioId);
  if (errConsent) {
    // Sin consentimiento no queda ninguna cuenta a medias: se deshace todo.
    await db.from("empresa_depositos").delete().eq("empresa_id", emp.empresa.id);
    await db.from("empresa_miembros").delete().eq("empresa_id", emp.empresa.id).eq("usuario_id", usuarioId);
    await db.from("empresas").delete().eq("id", emp.empresa.id);
    await borrarUsuario();
    return falla(500, "No se pudo registrar el consentimiento legal. Intentá de nuevo en unos minutos.");
  }
  return { status: 201, usuarioId, body: { ok: true, usuario: u.data, empresa: emp.empresa } };
}

/** POST /api/empresas/convertir — un dador PARTICULAR existente registra su empresa (conserva su cuenta e historial). */
export async function procesarConvertirEnEmpresa(db: ClienteDb, userId: string | null, body: unknown): Promise<Respuesta> {
  const s = await usuarioDeSesion(db, userId);
  if (!s.ok) return falla(s.status, s.error);
  if (s.usuario.rol !== "cliente") return falla(403, "Solo una cuenta de dador de cargas puede registrar una empresa dadora.");
  if (!body || typeof body !== "object" || Array.isArray(body)) return falla(400, "Body inválido");
  const permitidos = ["cuit", "razon_social", "nombre_fantasia", "contacto_nombre", "telefono", "direccion_fiscal", "deposito_nombre", "deposito_direccion"];
  const b = body as Record<string, unknown>;
  const desconocidas = Object.keys(b).filter((k) => !permitidos.includes(k));
  if (desconocidas.length) return falla(400, `Campos no permitidos: ${desconocidas.join(", ")}`);
  const d = validarDatosEmpresaDadora(b);
  if (!d.ok) return falla(400, d.error);

  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").eq("usuario_id", s.usuario.id);
  if (m.error) return falla(500, "Error interno");
  const titularidades = (m.data ?? []).filter((x: { usuario_id: string; roles: string[]; estado: string }) =>
    String(x.usuario_id) === s.usuario.id && x.estado !== "desvinculado" && Array.isArray(x.roles) && x.roles.includes("titular"));
  if (titularidades.length) {
    const ids = titularidades.map((x: { empresa_id: string }) => x.empresa_id);
    const e = await db.from("empresas").select("id, tipo").in("id", ids);
    if (e.error) return falla(500, "Error interno");
    if ((e.data ?? []).some((x: { tipo: string }) => x.tipo === "dadora")) return falla(409, "Tu cuenta ya es titular de una empresa dadora.");
  }
  const yaCuit = await db.from("empresas").select("id").eq("cuit", d.datos.cuit).eq("tipo", "dadora").maybeSingle();
  if (yaCuit.error) return falla(500, "Error interno");
  if (yaCuit.data) return falla(409, "Ya existe una empresa dadora registrada con ese CUIT.");

  const emp = await crearEmpresaDadoraPara(db, s.usuario.id, d, null);
  if (!emp.ok) return falla(emp.status, emp.error);
  return { status: 201, body: { ok: true, empresa: emp.empresa } };
}
