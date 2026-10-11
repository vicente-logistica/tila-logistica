import {
  permisosEfectivos, esTipoEmpresa, PERMISOS_DE_TRANSPORTE,
  type Permiso, type RolEmpresa, type TipoEmpresa, type EstadoVerificacion,
} from "./permisos.ts";

/**
 * Autorización por PERTENENCIA a una empresa (solo servidor; usa el cliente service_role que recibe por parámetro).
 *
 * Reglas:
 *   · `userId` sale SIEMPRE de requerirSesion() (sesión firmada). Nunca de x-user-id ni del body.
 *   · `empresaId` puede venir del pedido (URL o body), pero NO se confía en él: solo sirve para buscar la pertenencia
 *     (empresa_id, usuario_id) del usuario de la sesión. Si no hay pertenencia, se responde 404 "Empresa no encontrada"
 *     (igual que si no existiera): no se revela la existencia de empresas ajenas.
 *   · Cualquier dato inesperado → rechazo (falla cerrada).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ClienteDb = { from: (tabla: string) => any };

export const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EmpresaAutorizada {
  id: string;
  tipo: TipoEmpresa;
  estado_verificacion: EstadoVerificacion;
  politica_aceptacion: string;
  razon_social: string;
}

export type Autorizacion =
  | { ok: true; userId: string; empresa: EmpresaAutorizada; roles: RolEmpresa[]; permisos: Set<Permiso> }
  | { ok: false; status: 400 | 401 | 403 | 404 | 500; error: string };

const NO_ENCONTRADA = { ok: false as const, status: 404 as const, error: "Empresa no encontrada" };

/**
 * Cuentas que TILA dio de baja: con la cuenta suspendida o rechazada no se gestiona ninguna empresa, aunque la cookie de
 * sesión (90 días) siga vigente. `pendiente` NO bloquea: es el valor por defecto de clientes y cuentas `empresa`.
 */
export const ESTADOS_CUENTA_BLOQUEADOS = ["suspendido", "rechazado", "bloqueado"];

/** Usuario de la sesión: debe existir, no estar eliminado y no tener la cuenta suspendida ni rechazada. */
export async function usuarioDeSesion(db: ClienteDb, userId: string | null):
  Promise<{ ok: true; usuario: { id: string; rol: string | null; estado_aprobacion: string | null; vehiculo_activo_id: number | null } }
  | { ok: false; status: 401 | 403 | 500; error: string }> {
  if (!userId || !RE_UUID.test(userId)) return { ok: false, status: 401, error: "No autorizado" };
  const { data, error } = await db.from("usuarios")
    .select("id, rol, eliminado, estado_aprobacion, vehiculo_activo_id").eq("id", userId).maybeSingle();
  if (error) return { ok: false, status: 500, error: "Error interno" };
  if (!data || data.eliminado || String(data.id) !== userId) return { ok: false, status: 401, error: "No autorizado" };
  if (ESTADOS_CUENTA_BLOQUEADOS.includes(String(data.estado_aprobacion))) {
    return { ok: false, status: 403, error: "Tu cuenta está suspendida. Contactá a TILA." };
  }
  return { ok: true, usuario: { id: data.id, rol: data.rol ?? null, estado_aprobacion: data.estado_aprobacion ?? null, vehiculo_activo_id: data.vehiculo_activo_id ?? null } };
}

/**
 * Empresas cuyo TITULAR tiene la cuenta bloqueada por TILA (suspendida, rechazada o eliminada) y ningún otro titular con la
 * cuenta en regla. Decisión de negocio (2026-10-10): esa empresa queda SUSPENDIDA OPERATIVAMENTE (solo lectura) hasta que
 * un administrador de TILA lo resuelva, aunque su estado guardado todavía no lo diga. `null` = error de base.
 */
export async function empresasConTitularBloqueado(db: ClienteDb, empresaIds: string[]): Promise<Set<string> | null> {
  const out = new Set<string>();
  if (!empresaIds.length) return out;
  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").in("empresa_id", empresaIds).eq("estado", "activo");
  if (m.error) return null;
  const titulares = (m.data ?? []).filter((x: { roles: unknown }) => Array.isArray(x.roles) && x.roles.includes("titular")) as
    Array<{ empresa_id: string; usuario_id: string }>;
  if (!titulares.length) return out;
  const u = await db.from("usuarios").select("id, eliminado, estado_aprobacion").in("id", [...new Set(titulares.map((x) => String(x.usuario_id)))]);
  if (u.error) return null;
  const enRegla = new Set((u.data ?? [])
    .filter((x: { eliminado?: boolean; estado_aprobacion?: string | null }) => !x.eliminado && !ESTADOS_CUENTA_BLOQUEADOS.includes(String(x.estado_aprobacion)))
    .map((x: { id: string }) => String(x.id)));
  const porEmpresa = new Map<string, boolean>();
  for (const t of titulares) {
    const k = String(t.empresa_id);
    porEmpresa.set(k, (porEmpresa.get(k) ?? false) || enRegla.has(String(t.usuario_id)));
  }
  for (const [k, algunoEnRegla] of porEmpresa) if (!algunoEnRegla) out.add(k);
  return out;
}

export async function autorizarEmpresa(db: ClienteDb, userId: string | null, empresaId: unknown, permiso: Permiso): Promise<Autorizacion> {
  const u = await usuarioDeSesion(db, userId);
  if (!u.ok) return u;
  if (typeof empresaId !== "string" || !RE_UUID.test(empresaId)) return NO_ENCONTRADA;

  const m = await db.from("empresa_miembros")
    .select("empresa_id, usuario_id, roles, estado").eq("empresa_id", empresaId).eq("usuario_id", u.usuario.id).maybeSingle();
  if (m.error) return { ok: false, status: 500, error: "Error interno" };
  const miembro = m.data;
  // Doble control: la fila debe ser EXACTAMENTE de este usuario y de esta empresa.
  if (!miembro || String(miembro.usuario_id) !== u.usuario.id || String(miembro.empresa_id) !== empresaId) return NO_ENCONTRADA;
  if (miembro.estado === "desvinculado") return NO_ENCONTRADA;
  if (miembro.estado === "suspendido") return { ok: false, status: 403, error: "Tu acceso a esta empresa está suspendido." };

  const e = await db.from("empresas")
    .select("id, tipo, estado_verificacion, politica_aceptacion, razon_social").eq("id", empresaId).maybeSingle();
  if (e.error) return { ok: false, status: 500, error: "Error interno" };
  const empresa = e.data;
  if (!empresa || String(empresa.id) !== empresaId || !esTipoEmpresa(empresa.tipo)) return NO_ENCONTRADA;

  const bloqueadas = await empresasConTitularBloqueado(db, [empresaId]);
  if (!bloqueadas) return { ok: false, status: 500, error: "Error interno" };
  // Titular bloqueado por TILA → la empresa opera como SUSPENDIDA (solo lectura) hasta que un admin lo resuelva.
  if (bloqueadas.has(empresaId)) empresa.estado_verificacion = "suspendida";

  const roles = Array.isArray(miembro.roles) ? (miembro.roles as RolEmpresa[]) : [];
  const permisos = permisosEfectivos({ tipo: empresa.tipo, estadoEmpresa: empresa.estado_verificacion, estadoMiembro: miembro.estado, roles });
  if (!permisos.has(permiso)) {
    const conEmpresaAprobada = permisosEfectivos({ tipo: empresa.tipo, estadoEmpresa: "aprobada", estadoMiembro: miembro.estado, roles });
    if (PERMISOS_DE_TRANSPORTE.includes(permiso) && empresa.estado_verificacion !== "aprobada" && conEmpresaAprobada.has(permiso)) {
      return { ok: false, status: 403, error: "La empresa debe estar verificada por TILA antes de operar transportes." };
    }
    if (empresa.estado_verificacion === "suspendida") return { ok: false, status: 403, error: "La empresa está suspendida." };
    return { ok: false, status: 403, error: "No tenés permiso para esta acción en esta empresa." };
  }
  return {
    ok: true,
    userId: u.usuario.id,
    empresa: {
      id: empresa.id, tipo: empresa.tipo, estado_verificacion: empresa.estado_verificacion,
      politica_aceptacion: empresa.politica_aceptacion, razon_social: empresa.razon_social,
    },
    roles,
    permisos,
  };
}

export interface PertenenciaResumen {
  empresa_id: string;
  tipo: TipoEmpresa;
  razon_social: string;
  estado_verificacion: EstadoVerificacion;
  roles: RolEmpresa[];
  permisos: Permiso[];
}

/** Empresas del usuario de la sesión (solo pertenencias activas). Nunca recibe un usuario_id del navegador. */
export async function misEmpresas(db: ClienteDb, userId: string | null):
  Promise<{ ok: true; empresas: PertenenciaResumen[]; rol: string | null } | { ok: false; status: 401 | 403 | 500; error: string }> {
  const u = await usuarioDeSesion(db, userId);
  if (!u.ok) return u;
  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado").eq("usuario_id", u.usuario.id).eq("estado", "activo");
  if (m.error) return { ok: false, status: 500, error: "Error interno" };
  const propias = (m.data ?? []).filter((x: { usuario_id: unknown }) => String(x.usuario_id) === u.usuario.id);
  if (!propias.length) return { ok: true, empresas: [], rol: u.usuario.rol };
  const ids = propias.map((x: { empresa_id: string }) => x.empresa_id);
  const e = await db.from("empresas").select("id, tipo, razon_social, estado_verificacion").in("id", ids);
  if (e.error) return { ok: false, status: 500, error: "Error interno" };
  const porId = new Map((e.data ?? []).map((x: { id: string }) => [String(x.id), x]));
  const bloqueadas = await empresasConTitularBloqueado(db, ids.map(String));
  if (!bloqueadas) return { ok: false, status: 500, error: "Error interno" };
  for (const id of bloqueadas) { const x = porId.get(id) as { estado_verificacion?: string } | undefined; if (x) x.estado_verificacion = "suspendida"; }
  const empresas: PertenenciaResumen[] = [];
  for (const p of propias) {
    const emp = porId.get(String(p.empresa_id)) as { id: string; tipo: TipoEmpresa; razon_social: string; estado_verificacion: EstadoVerificacion } | undefined;
    if (!emp || !esTipoEmpresa(emp.tipo)) continue;
    const roles = Array.isArray(p.roles) ? (p.roles as RolEmpresa[]) : [];
    empresas.push({
      empresa_id: emp.id, tipo: emp.tipo, razon_social: emp.razon_social, estado_verificacion: emp.estado_verificacion, roles,
      permisos: [...permisosEfectivos({ tipo: emp.tipo, estadoEmpresa: emp.estado_verificacion, estadoMiembro: "activo", roles })],
    });
  }
  return { ok: true, empresas, rol: u.usuario.rol };
}
