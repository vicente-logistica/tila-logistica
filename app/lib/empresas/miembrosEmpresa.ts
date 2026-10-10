import crypto from "node:crypto";
import { autorizarEmpresa, usuarioDeSesion, RE_UUID, type ClienteDb } from "./autorizarEmpresa.ts";
import { clienteDeEmpresa, validarCampos } from "./consultasEmpresa.ts";
import { rolesValidosParaTipo, type RolEmpresa } from "./permisos.ts";
import { ESTADOS_VIAJE_ACTIVOS } from "./estadosViaje.ts";
import { LARGO_MINIMO_PASSWORD_EMPRESA, RE_EMAIL, esDuplicado, type DependenciasRegistro } from "./registroDadora.ts";

/**
 * MIEMBROS e INVITACIONES de una empresa transportista (fase 4).
 *
 * Reglas de seguridad:
 *   · El usuario que actúa sale SIEMPRE de la sesión firmada; la empresa se autoriza con autorizarEmpresa() y toda
 *     lectura/escritura de tablas de la empresa pasa por clienteDeEmpresa() (filtro de empresa forzado).
 *   · Un usuario tiene UNA fila por empresa con VARIOS roles; puede pertenecer a varias empresas.
 *   · Escalamiento de privilegios: el rol `titular` nunca se otorga ni se quita por acá; solo el titular puede otorgar
 *     `administrador` o modificar a un administrador; nadie cambia su propio estado; el titular no se suspende ni se
 *     desvincula.
 *   · El rol `chofer` solo puede tenerlo una cuenta de chofer de TILA (usuarios.rol = chofer); para conducir además
 *     hace falta la cuenta aprobada, la empresa aprobada y (fase 5) vehículo y habilitación: lo valida contextoChofer.ts.
 *   · Quitar el rol chofer, suspender o desvincular a quien tiene viajes de la empresa EN CURSO → 409 (no se deja un
 *     viaje sin responsable). Al perder `conducir`, su contexto de empresa vuelve a independiente y sus habilitaciones
 *     de flota se cierran.
 *   · Invitaciones: token aleatorio de 256 bits que se muestra UNA vez; en la base solo su SHA-256. Vencen a los 7 días.
 *     Solo la persona invitada (mismo email o DNI de su cuenta) puede aceptarla.
 */

type Respuesta = { status: number; body: Record<string, unknown>; usuarioId?: string };
const falla = (status: number, error: string): Respuesta => ({ status, body: { error } });
const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const DIAS_VIGENCIA_INVITACION = 7;
export const MAX_INVITACIONES_PENDIENTES = 100;
const ROLES_INVITABLES: readonly RolEmpresa[] = ["administrador", "despachante", "chofer"];
const RE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
const normalizarDni = (v: unknown) => texto(v).replace(/[.\s-]/g, "");

/** Solo transportistas en la fase 4 (las dadoras ya tienen titular; sus administradores llegan en una fase posterior). */
const soloTransportista = (tipo: string): Respuesta | null =>
  tipo === "transportista" ? null : falla(400, "La gestión de miembros e invitaciones está disponible para empresas transportistas.");

// ── Miembros ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function procesarListarMiembros(db: ClienteDb, userId: string | null, empresaId: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_miembros");
  if (!a.ok) return falla(a.status, a.error);
  const nt = soloTransportista(a.empresa.tipo);
  if (nt) return nt;
  const m = await clienteDeEmpresa(db, a.empresa).select("empresa_miembros", "usuario_id, roles, estado, alta_at, baja_at");
  if (m.error) return falla(500, "Error interno");
  const filas = (m.data ?? []).filter((x: { estado: string }) => x.estado !== "desvinculado");
  const ids = filas.map((x: { usuario_id: string }) => x.usuario_id);
  const u = ids.length ? await db.from("usuarios").select("id, nombre, email, telefono, rol, estado_aprobacion").in("id", ids) : { data: [], error: null };
  if (u.error) return falla(500, "Error interno");
  const porId = new Map((u.data ?? []).map((x: { id: string }) => [String(x.id), x]));
  const miembros = filas.map((x: { usuario_id: string; roles: string[]; estado: string; alta_at: string }) => {
    const p = porId.get(String(x.usuario_id)) as { nombre?: string; email?: string; telefono?: string; rol?: string; estado_aprobacion?: string } | undefined;
    return {
      usuario_id: x.usuario_id, roles: x.roles, estado: x.estado, alta_at: x.alta_at,
      nombre: p?.nombre ?? null, email: p?.email ?? null, telefono: p?.telefono ?? null,
      // Solo para saber si puede tener el rol chofer y si TILA ya aprobó su cuenta de chofer.
      cuenta_chofer: p?.rol === "chofer", chofer_aprobado: p?.rol === "chofer" && p?.estado_aprobacion === "aprobado",
      es_usted: String(x.usuario_id) === a.userId,
    };
  });
  return { status: 200, body: { ok: true, miembros, mis_roles: a.roles } };
}

async function viajesEmpresaEnCurso(db: ClienteDb, empresa: { id: string; tipo: "dadora" | "transportista" }, choferId: string): Promise<boolean | null> {
  const r = await clienteDeEmpresa(db, empresa).select("cargas", "id, chofer_id, estado").eq("chofer_id", choferId).in("estado", [...ESTADOS_VIAJE_ACTIVOS]);
  if (r.error) return null;
  return (r.data ?? []).some((x: { chofer_id: unknown }) => String(x.chofer_id) === choferId);
}

/**
 * PATCH /api/empresas/[id]/miembros/[usuarioId] — body { roles?: string[], estado?: "activo" | "suspendido" | "desvinculado" }.
 */
export async function procesarEditarMiembro(db: ClienteDb, userId: string | null, empresaId: unknown, objetivoId: unknown, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_miembros");
  if (!a.ok) return falla(a.status, a.error);
  const nt = soloTransportista(a.empresa.tipo);
  if (nt) return nt;
  if (typeof objetivoId !== "string" || !RE_UUID.test(objetivoId)) return falla(404, "Miembro no encontrado");
  const v = validarCampos(body, ["roles", "estado"]);
  if (!v.ok) return falla(400, v.error);
  if (!("roles" in v.datos) && !("estado" in v.datos)) return falla(400, "Nada para actualizar.");

  const c = clienteDeEmpresa(db, a.empresa);
  const m = await c.select("empresa_miembros", "usuario_id, roles, estado").eq("usuario_id", objetivoId).maybeSingle();
  if (m.error) return falla(500, "Error interno");
  if (!m.data || String(m.data.usuario_id) !== objetivoId || m.data.estado === "desvinculado") return falla(404, "Miembro no encontrado");
  const actuales: string[] = Array.isArray(m.data.roles) ? m.data.roles : [];
  const actorTitular = a.roles.includes("titular");
  const esUnoMismo = objetivoId === a.userId;
  const objetivoTitular = actuales.includes("titular");

  // Jerarquía: un administrador no toca al titular ni a otros administradores, ni se modifica a sí mismo.
  if (!actorTitular && (objetivoTitular || actuales.includes("administrador") || esUnoMismo)) {
    return falla(403, "Solo el titular puede modificar a administradores o al titular.");
  }

  const cambios: Record<string, unknown> = {};
  let nuevos = actuales;
  if ("roles" in v.datos) {
    const roles = v.datos.roles;
    if (!rolesValidosParaTipo(roles, a.empresa.tipo)) return falla(400, "Roles inválidos para una empresa transportista.");
    if (roles.includes("titular") !== objetivoTitular) return falla(400, "El rol de titular no se otorga ni se quita desde acá.");
    if (!actorTitular && roles.includes("administrador")) return falla(403, "Solo el titular puede otorgar el rol de administrador.");
    if (roles.includes("chofer") && !actuales.includes("chofer")) {
      const u = await db.from("usuarios").select("id, rol, eliminado").eq("id", objetivoId).maybeSingle();
      if (u.error) return falla(500, "Error interno");
      if (!u.data || u.data.eliminado || u.data.rol !== "chofer") return falla(409, "Solo una cuenta de chofer de TILA puede tener el rol de chofer.");
    }
    nuevos = roles;
    cambios.roles = roles;
  }
  if ("estado" in v.datos) {
    const estado = String(v.datos.estado);
    if (!["activo", "suspendido", "desvinculado"].includes(estado)) return falla(400, "Estado inválido (activo, suspendido o desvinculado).");
    if (esUnoMismo) return falla(400, "No podés cambiar tu propio estado en la empresa.");
    if (objetivoTitular && estado !== "activo") return falla(400, "El titular no se puede suspender ni desvincular.");
    if (estado !== m.data.estado) {
      cambios.estado = estado;
      cambios.baja_at = estado === "desvinculado" ? ahora.toISOString() : null;
    }
  }
  if (!Object.keys(cambios).length) return falla(400, "Nada para actualizar.");

  // ¿Deja de poder conducir para la empresa? Entonces no puede tener viajes de la empresa en curso.
  const pierdeConducir = actuales.includes("chofer") && (!nuevos.includes("chofer") || (cambios.estado !== undefined && cambios.estado !== "activo"));
  if (pierdeConducir) {
    const enCurso = await viajesEmpresaEnCurso(db, a.empresa, objetivoId);
    if (enCurso === null) return falla(500, "Error interno");
    if (enCurso) return falla(409, "Tiene viajes de la empresa en curso: esperá a que terminen o reasignalos antes del retiro.");
  }

  // Condición sobre el estado leído: si otro administrador lo cambió en el medio, no se pisa.
  const u = await c.update("empresa_miembros", cambios).eq("usuario_id", objetivoId).eq("estado", m.data.estado).select("usuario_id, roles, estado");
  if (u.error) return falla(500, "Error interno");
  if (!(u.data ?? []).length) return falla(409, "El miembro cambió mientras tanto. Recargá y volvé a intentar.");

  if (pierdeConducir) {
    // Su "operando como" vuelve a independiente (solo si apuntaba a ESTA empresa) y se cierran sus habilitaciones.
    await db.from("chofer_contexto").update({ empresa_id: null, vehiculo_id: null }).eq("usuario_id", objetivoId).eq("empresa_id", a.empresa.id);
    await c.update("flota_habilitaciones", { hasta: ahora.toISOString() }).eq("chofer_id", objetivoId).is("hasta", null);
  }
  return procesarListarMiembros(db, a.userId, a.empresa.id);
}

// ── Invitaciones (gestión por la empresa) ─────────────────────────────────────────────────────────────────────────────
const CAMPOS_INVITACION_PUBLICOS = "id, email, dni, roles, estado, expira_at, created_at, aceptada_at";

const estadoVisible = (x: { estado: string; expira_at: string }, ahora: Date) =>
  x.estado === "pendiente" && Date.parse(x.expira_at) <= ahora.getTime() ? "vencida" : x.estado;

export async function procesarListarInvitaciones(db: ClienteDb, userId: string | null, empresaId: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_miembros");
  if (!a.ok) return falla(a.status, a.error);
  const nt = soloTransportista(a.empresa.tipo);
  if (nt) return nt;
  const r = await clienteDeEmpresa(db, a.empresa).select("empresa_invitaciones", CAMPOS_INVITACION_PUBLICOS).order("created_at", { ascending: false }).limit(200);
  if (r.error) return falla(500, "Error interno");
  const invitaciones = (r.data ?? []).map((x: { estado: string; expira_at: string }) => ({ ...x, estado: estadoVisible(x, ahora) }));
  return { status: 200, body: { ok: true, invitaciones } };
}

/** POST /api/empresas/[id]/invitaciones — body { email?, dni?, roles }. Devuelve el token UNA sola vez. */
export async function procesarCrearInvitacion(db: ClienteDb, userId: string | null, empresaId: unknown, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_miembros");
  if (!a.ok) return falla(a.status, a.error);
  const nt = soloTransportista(a.empresa.tipo);
  if (nt) return nt;
  const v = validarCampos(body, ["email", "dni", "roles"]);
  if (!v.ok) return falla(400, v.error);
  const email = texto(v.datos.email).toLowerCase() || null;
  const dni = normalizarDni(v.datos.dni) || null;
  if (!email && !dni) return falla(400, "Indicá el email o el DNI de la persona invitada.");
  if (email && (!RE_EMAIL.test(email) || email.length > 200)) return falla(400, "Email inválido.");
  if (dni && !/^\d{7,9}$/.test(dni)) return falla(400, "DNI inválido (7 a 9 dígitos).");
  const roles = v.datos.roles;
  if (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length || !roles.every((r) => (ROLES_INVITABLES as readonly unknown[]).includes(r))) {
    return falla(400, "Roles inválidos (administrador, despachante o chofer).");
  }
  if (roles.includes("administrador") && !a.roles.includes("titular")) return falla(403, "Solo el titular puede invitar administradores.");

  const c = clienteDeEmpresa(db, a.empresa);
  const pend = await c.select("empresa_invitaciones", "id, email, dni, estado, expira_at").eq("estado", "pendiente");
  if (pend.error) return falla(500, "Error interno");
  const vigentes = (pend.data ?? []).filter((x: { expira_at: string }) => Date.parse(x.expira_at) > ahora.getTime());
  if (vigentes.length >= MAX_INVITACIONES_PENDIENTES) return falla(400, `Máximo ${MAX_INVITACIONES_PENDIENTES} invitaciones pendientes.`);
  if (vigentes.some((x: { email: string | null; dni: string | null }) => (email && x.email === email) || (dni && x.dni === dni))) {
    return falla(409, "Ya hay una invitación pendiente para esa persona. Revocala para crear otra.");
  }
  // ¿Ya es miembro activo? (por email o DNI de una cuenta existente)
  const filtrosCuenta = [email ? db.from("usuarios").select("id").eq("email", email) : null, dni ? db.from("usuarios").select("id").eq("dni", dni) : null].filter(Boolean);
  const cuentas: string[] = [];
  for (const q of filtrosCuenta) {
    const r = await q;
    if (r.error) return falla(500, "Error interno");
    for (const x of r.data ?? []) cuentas.push(String(x.id));
  }
  if (cuentas.length) {
    const mm = await c.select("empresa_miembros", "usuario_id, estado").in("usuario_id", cuentas);
    if (mm.error) return falla(500, "Error interno");
    if ((mm.data ?? []).some((x: { estado: string }) => x.estado === "activo")) return falla(409, "Esa persona ya es miembro de la empresa: editá sus roles.");
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const expira = new Date(ahora.getTime() + DIAS_VIGENCIA_INVITACION * 86_400_000).toISOString();
  const r = await c.insert("empresa_invitaciones", { email, dni, roles, token_hash: hashToken(token), estado: "pendiente", expira_at: expira, invitado_por: a.userId });
  if (r.error) return falla(500, "Error interno");
  return { status: 201, body: { ok: true, token, invitacion: { email, dni, roles, expira_at: expira } } };
}

export async function procesarRevocarInvitacion(db: ClienteDb, userId: string | null, empresaId: unknown, invitacionId: unknown): Promise<Respuesta> {
  const a = await autorizarEmpresa(db, userId, empresaId, "gestionar_miembros");
  if (!a.ok) return falla(a.status, a.error);
  const nt = soloTransportista(a.empresa.tipo);
  if (nt) return nt;
  if (typeof invitacionId !== "string" || !RE_UUID.test(invitacionId)) return falla(404, "Invitación no encontrada");
  const r = await clienteDeEmpresa(db, a.empresa).update("empresa_invitaciones", { estado: "revocada" })
    .eq("id", invitacionId).eq("estado", "pendiente").select("id");
  if (r.error) return falla(500, "Error interno");
  if (!(r.data ?? []).length) return falla(404, "Invitación no encontrada o ya utilizada");
  return procesarListarInvitaciones(db, a.userId, a.empresa.id);
}

// ── Invitaciones (lado de la persona invitada) ─────────────────────────────────────────────────────────────────────────
type FilaInvitacion = { id: string; empresa_id: string; email: string | null; dni: string | null; roles: string[]; estado: string; expira_at: string; token_hash: string };

/** Busca una invitación PENDIENTE y vigente por token. Marca `vencida` si expiró. */
async function invitacionPorToken(db: ClienteDb, token: unknown, ahora: Date):
  Promise<{ ok: true; inv: FilaInvitacion; empresa: { id: string; tipo: string; razon_social: string; estado_verificacion: string } } | { ok: false; r: Respuesta }> {
  const NO = { ok: false as const, r: falla(404, "Invitación inexistente o ya utilizada.") };
  if (typeof token !== "string" || !RE_TOKEN.test(token)) return NO;
  const h = hashToken(token);
  const i = await db.from("empresa_invitaciones").select("id, empresa_id, email, dni, roles, estado, expira_at, token_hash").eq("token_hash", h).maybeSingle();
  if (i.error) return { ok: false, r: falla(500, "Error interno") };
  if (!i.data || i.data.token_hash !== h || i.data.estado !== "pendiente") return NO;
  if (Date.parse(i.data.expira_at) <= ahora.getTime()) {
    await db.from("empresa_invitaciones").update({ estado: "vencida" }).eq("id", i.data.id).eq("estado", "pendiente");
    return { ok: false, r: falla(410, "La invitación venció. Pedile a la empresa una nueva.") };
  }
  const e = await db.from("empresas").select("id, tipo, razon_social, estado_verificacion").eq("id", i.data.empresa_id).maybeSingle();
  if (e.error) return { ok: false, r: falla(500, "Error interno") };
  if (!e.data || String(e.data.id) !== String(i.data.empresa_id) || e.data.tipo !== "transportista") return NO;
  if (e.data.estado_verificacion === "suspendida") return { ok: false, r: falla(409, "La empresa está suspendida: no se pueden aceptar invitaciones por ahora.") };
  return { ok: true, inv: i.data, empresa: e.data };
}

const enmascararEmail = (e: string | null) => {
  if (!e) return null;
  const [u, d] = e.split("@");
  return `${u.slice(0, 2)}${"•".repeat(Math.max(1, u.length - 2))}@${d}`;
};

/** POST /api/empresas/invitaciones/ver — público con token: qué empresa invita y con qué roles (sin datos personales). */
export async function procesarVerInvitacion(db: ClienteDb, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const v = validarCampos(body, ["token"]);
  if (!v.ok) return falla(400, v.error);
  const x = await invitacionPorToken(db, v.datos.token, ahora);
  if (!x.ok) return x.r;
  return {
    status: 200,
    body: {
      ok: true, empresa: { razon_social: x.empresa.razon_social, estado_verificacion: x.empresa.estado_verificacion },
      roles: x.inv.roles, expira_at: x.inv.expira_at, email: enmascararEmail(x.inv.email), por_dni: !!x.inv.dni,
      requiere_cuenta_chofer: x.inv.roles.includes("chofer"),
      puede_crear_cuenta: !!x.inv.email && !x.inv.roles.includes("chofer"),
    },
  };
}

/** ¿La invitación es para este usuario? (email o DNI de su cuenta). */
async function esDestinatario(db: ClienteDb, inv: FilaInvitacion, usuarioId: string): Promise<boolean | null> {
  const u = await db.from("usuarios").select("id, email, dni").eq("id", usuarioId).maybeSingle();
  if (u.error) return null;
  if (!u.data) return false;
  const email = texto(u.data.email).toLowerCase();
  const dni = normalizarDni(u.data.dni);
  return (!!inv.email && email === inv.email) || (!!inv.dni && !!dni && dni === inv.dni);
}

/** Toma la invitación (pendiente → aceptada, condicional) y da de alta o actualiza la pertenencia. Compensa si falla. */
async function concretarAceptacion(db: ClienteDb, inv: FilaInvitacion, usuarioId: string, ahora: Date): Promise<{ ok: true; nueva: boolean } | { ok: false; r: Respuesta }> {
  const ex = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").eq("empresa_id", inv.empresa_id).eq("usuario_id", usuarioId).maybeSingle();
  if (ex.error) return { ok: false, r: falla(500, "Error interno") };
  const previa = ex.data && String(ex.data.usuario_id) === usuarioId && String(ex.data.empresa_id) === String(inv.empresa_id) ? ex.data : null;
  if (previa?.estado === "suspendido") return { ok: false, r: falla(409, "Tu acceso a esta empresa está suspendido: hablá con el titular.") };

  const t = await db.from("empresa_invitaciones").update({ estado: "aceptada", aceptada_por: usuarioId, aceptada_at: ahora.toISOString() })
    .eq("id", inv.id).eq("estado", "pendiente").select("id");
  if (t.error) return { ok: false, r: falla(500, "Error interno") };
  if (!(t.data ?? []).length) return { ok: false, r: falla(409, "La invitación ya fue utilizada.") };
  const devolver = () => db.from("empresa_invitaciones").update({ estado: "pendiente", aceptada_por: null, aceptada_at: null })
    .eq("id", inv.id).eq("estado", "aceptada").eq("aceptada_por", usuarioId);

  let w;
  if (!previa) {
    w = await db.from("empresa_miembros").insert([{ empresa_id: inv.empresa_id, usuario_id: usuarioId, roles: inv.roles, estado: "activo" }]);
  } else if (previa.estado === "activo") {
    const union = [...new Set([...(Array.isArray(previa.roles) ? previa.roles : []), ...inv.roles])];
    w = await db.from("empresa_miembros").update({ roles: union }).eq("empresa_id", inv.empresa_id).eq("usuario_id", usuarioId).eq("estado", "activo");
  } else {
    w = await db.from("empresa_miembros").update({ roles: inv.roles, estado: "activo", baja_at: null, alta_at: ahora.toISOString() })
      .eq("empresa_id", inv.empresa_id).eq("usuario_id", usuarioId).eq("estado", "desvinculado");
  }
  if (w.error) { await devolver(); return { ok: false, r: falla(500, "No se pudo aceptar la invitación.") }; }
  return { ok: true, nueva: !previa };
}

/** POST /api/empresas/invitaciones/aceptar — body { token }; el usuario es el de la SESIÓN. */
export async function procesarAceptarInvitacion(db: ClienteDb, userId: string | null, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const s = await usuarioDeSesion(db, userId);
  if (!s.ok) return falla(s.status, s.error);
  if (s.usuario.rol === "admin") return falla(403, "Una cuenta de administrador de TILA no puede pertenecer a empresas.");
  const v = validarCampos(body, ["token"]);
  if (!v.ok) return falla(400, v.error);
  const x = await invitacionPorToken(db, v.datos.token, ahora);
  if (!x.ok) return x.r;
  const dest = await esDestinatario(db, x.inv, s.usuario.id);
  if (dest === null) return falla(500, "Error interno");
  if (!dest) return falla(403, "Esta invitación es para otra persona (el email o DNI no coincide con tu cuenta).");
  if (x.inv.roles.includes("chofer") && s.usuario.rol !== "chofer") {
    return falla(409, "La invitación incluye el rol de chofer: necesitás una cuenta de chofer de TILA con ese email o DNI.");
  }
  const c = await concretarAceptacion(db, x.inv, s.usuario.id, ahora);
  if (!c.ok) return c.r;
  return { status: 200, body: { ok: true, empresa: { id: x.empresa.id, razon_social: x.empresa.razon_social }, roles: x.inv.roles } };
}

export async function procesarRechazarInvitacion(db: ClienteDb, userId: string | null, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const s = await usuarioDeSesion(db, userId);
  if (!s.ok) return falla(s.status, s.error);
  const v = validarCampos(body, ["token"]);
  if (!v.ok) return falla(400, v.error);
  const x = await invitacionPorToken(db, v.datos.token, ahora);
  if (!x.ok) return x.r;
  const dest = await esDestinatario(db, x.inv, s.usuario.id);
  if (dest === null) return falla(500, "Error interno");
  if (!dest) return falla(403, "Esta invitación es para otra persona.");
  const r = await db.from("empresa_invitaciones").update({ estado: "rechazada" }).eq("id", x.inv.id).eq("estado", "pendiente").select("id");
  if (r.error) return falla(500, "Error interno");
  if (!(r.data ?? []).length) return falla(409, "La invitación ya fue utilizada.");
  return { status: 200, body: { ok: true } };
}

/**
 * POST /api/empresas/invitaciones/registro — público con token: crea una cuenta `empresa` (administrador / despachante
 * sin cuenta en TILA) con el EMAIL de la invitación y la acepta. No sirve para choferes (necesitan la cuenta de chofer
 * con su documentación y la aprobación de TILA).
 */
export async function procesarRegistroConInvitacion(deps: DependenciasRegistro, body: unknown, ahora: Date = new Date()): Promise<Respuesta> {
  const v = validarCampos(body, ["token", "nombre", "telefono", "password", "acepta_terminos"]);
  if (!v.ok) return falla(400, v.error);
  const nombre = texto(v.datos.nombre);
  const telefono = texto(v.datos.telefono);
  if (nombre.length < 2 || nombre.length > 120) return falla(400, "Indicá tu nombre.");
  if (telefono.length < 6 || telefono.length > 40) return falla(400, "El teléfono es obligatorio.");
  const password = v.datos.password;
  if (typeof password !== "string" || password.length < LARGO_MINIMO_PASSWORD_EMPRESA || password.length > 200) {
    return falla(400, `La contraseña debe tener al menos ${LARGO_MINIMO_PASSWORD_EMPRESA} caracteres.`);
  }
  if (v.datos.acepta_terminos !== true) return falla(400, "Debés aceptar los Términos y Condiciones y la Política de Privacidad.");

  const { db } = deps;
  const x = await invitacionPorToken(db, v.datos.token, ahora);
  if (!x.ok) return x.r;
  if (x.inv.roles.includes("chofer")) return falla(409, "Para el rol de chofer registrate como chofer en TILA y después aceptá la invitación.");
  if (!x.inv.email) return falla(409, "Esta invitación es por DNI: ingresá con tu cuenta de TILA para aceptarla.");
  const email = x.inv.email;
  const ya = await db.from("usuarios").select("id").eq("email", email).maybeSingle();
  if (ya.error) return falla(500, "Error interno");
  if (ya.data) return falla(409, "Ya tenés una cuenta con ese email: ingresá y aceptá la invitación.");

  const hash = await deps.hashPassword(password);
  const u = await db.from("usuarios").insert([{
    nombre, email, password: hash, telefono, rol: "empresa", estado_doc: "pendiente_actualizacion",
    acepta_terminos: true, fecha_aceptacion_terminos: ahora.toISOString(),
  }]).select("id, nombre, email, rol, telefono").single();
  if (u.error || !u.data) return esDuplicado(u.error) ? falla(409, "Ya existe una cuenta con ese email.") : falla(500, "Error al crear la cuenta.");
  const usuarioId = String(u.data.id);
  const borrarUsuario = () => db.from("usuarios").delete().eq("id", usuarioId).eq("email", email);

  const c = await concretarAceptacion(db, x.inv, usuarioId, ahora);
  if (!c.ok) { await borrarUsuario(); return c.r; }
  const errConsent = await deps.registrarConsentimiento(usuarioId);
  if (errConsent) {
    await db.from("empresa_miembros").delete().eq("empresa_id", x.inv.empresa_id).eq("usuario_id", usuarioId);
    await db.from("empresa_invitaciones").update({ estado: "pendiente", aceptada_por: null, aceptada_at: null })
      .eq("id", x.inv.id).eq("estado", "aceptada").eq("aceptada_por", usuarioId);
    await borrarUsuario();
    return falla(500, "No se pudo registrar el consentimiento legal. Intentá de nuevo en unos minutos.");
  }
  return { status: 201, usuarioId, body: { ok: true, usuario: u.data, empresa: { id: x.empresa.id, razon_social: x.empresa.razon_social } } };
}
