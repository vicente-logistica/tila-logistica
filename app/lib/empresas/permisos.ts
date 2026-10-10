/**
 * Permisos del módulo de empresas (funciones PURAS, sin base de datos).
 *
 * Un usuario puede pertenecer a varias empresas y tener VARIOS roles en cada una (empresa_miembros.roles).
 * Los permisos efectivos son la UNIÓN de los permisos de sus roles, filtrada por:
 *   1. los roles que admite el tipo de empresa (una dadora no tiene choferes ni despachantes);
 *   2. el estado de la pertenencia (solo `activo` otorga permisos);
 *   3. el estado de verificación de la empresa (verificación obligatoria antes de operar transporte).
 */

export const TIPOS_EMPRESA = ["dadora", "transportista"] as const;
export type TipoEmpresa = (typeof TIPOS_EMPRESA)[number];

export const ROLES_EMPRESA = ["titular", "administrador", "despachante", "chofer"] as const;
export type RolEmpresa = (typeof ROLES_EMPRESA)[number];

export const ESTADOS_VERIFICACION = ["pendiente", "aprobada", "rechazada", "suspendida"] as const;
export type EstadoVerificacion = (typeof ESTADOS_VERIFICACION)[number];

export const PERMISOS = [
  "ver_empresa",            // datos básicos de la empresa
  "editar_empresa",         // datos de contacto y fiscales
  "gestionar_documentacion",
  "gestionar_miembros",     // invitar, desvincular, cambiar roles
  "configurar_politica",    // quién acepta cargas (chofer / despachante / ambos)
  "ver_liquidaciones",
  "gestionar_depositos",    // dadora
  "publicar_cargas",        // dadora
  "ver_cargas_empresa",     // dadora: las cargas publicadas por la empresa
  "gestionar_flota",        // transportista: vehículos y habilitaciones
  "despachar",              // transportista: asignar / reasignar
  "ver_viajes_empresa",     // transportista: viajes hechos para la empresa
  "conducir",               // transportista: operar como chofer de la empresa
] as const;
export type Permiso = (typeof PERMISOS)[number];

/** Roles que admite cada tipo de empresa. */
export const ROLES_POR_TIPO: Record<TipoEmpresa, readonly RolEmpresa[]> = {
  dadora: ["titular", "administrador"],
  transportista: ["titular", "administrador", "despachante", "chofer"],
};

/** Permisos que tienen sentido en cada tipo de empresa. */
const PERMISOS_POR_TIPO: Record<TipoEmpresa, readonly Permiso[]> = {
  dadora: ["ver_empresa", "editar_empresa", "gestionar_documentacion", "gestionar_miembros", "ver_liquidaciones",
    "gestionar_depositos", "publicar_cargas", "ver_cargas_empresa"],
  transportista: ["ver_empresa", "editar_empresa", "gestionar_documentacion", "gestionar_miembros", "configurar_politica",
    "ver_liquidaciones", "gestionar_flota", "despachar", "ver_viajes_empresa", "conducir"],
};

const PERMISOS_POR_ROL: Record<RolEmpresa, readonly Permiso[]> = {
  titular: ["ver_empresa", "editar_empresa", "gestionar_documentacion", "gestionar_miembros", "configurar_politica",
    "ver_liquidaciones", "gestionar_depositos", "publicar_cargas", "ver_cargas_empresa", "gestionar_flota", "despachar",
    "ver_viajes_empresa"],
  administrador: ["ver_empresa", "editar_empresa", "gestionar_documentacion", "gestionar_miembros", "ver_liquidaciones",
    "gestionar_depositos", "publicar_cargas", "ver_cargas_empresa", "gestionar_flota", "despachar", "ver_viajes_empresa"],
  despachante: ["ver_empresa", "despachar", "ver_viajes_empresa"],
  chofer: ["ver_empresa", "conducir"],
};

/** Permisos que siguen valiendo con la empresa en cada estado. */
const SOLO_LECTURA: readonly Permiso[] = ["ver_empresa", "ver_liquidaciones", "ver_cargas_empresa", "ver_viajes_empresa"];
const CORREGIR_DATOS: readonly Permiso[] = [...SOLO_LECTURA, "editar_empresa", "gestionar_documentacion", "gestionar_miembros",
  "configurar_politica", "gestionar_depositos", "gestionar_flota"];
/** Operaciones de TRANSPORTE: exigen empresa aprobada (verificación documental obligatoria). */
export const PERMISOS_DE_TRANSPORTE: readonly Permiso[] = ["despachar", "conducir"];

export function esRolEmpresa(x: unknown): x is RolEmpresa {
  return typeof x === "string" && (ROLES_EMPRESA as readonly string[]).includes(x);
}
export function esTipoEmpresa(x: unknown): x is TipoEmpresa {
  return typeof x === "string" && (TIPOS_EMPRESA as readonly string[]).includes(x);
}

/** ¿Este conjunto de roles es válido para el tipo de empresa? (sin repetidos, al menos uno, todos admitidos) */
export function rolesValidosParaTipo(roles: unknown, tipo: TipoEmpresa): roles is RolEmpresa[] {
  if (!Array.isArray(roles) || roles.length === 0) return false;
  if (new Set(roles).size !== roles.length) return false;
  return roles.every((r) => esRolEmpresa(r) && ROLES_POR_TIPO[tipo].includes(r));
}

/** Permisos de la empresa según su estado de verificación (antes de mirar los roles). */
export function permisosSegunEstado(tipo: TipoEmpresa, estado: EstadoVerificacion): readonly Permiso[] {
  if (estado === "aprobada") return PERMISOS_POR_TIPO[tipo];
  if (estado === "suspendida") return SOLO_LECTURA.filter((p) => PERMISOS_POR_TIPO[tipo].includes(p));
  // pendiente o rechazada: puede corregir datos y documentos. La dadora además puede publicar mientras está
  // PENDIENTE (como cualquier particular); la transportista no puede transportar hasta estar aprobada.
  const base = CORREGIR_DATOS.filter((p) => PERMISOS_POR_TIPO[tipo].includes(p));
  if (tipo === "dadora" && estado === "pendiente") return [...base, "publicar_cargas", "ver_cargas_empresa"];
  return base;
}

export interface EntradaPermisos {
  tipo: TipoEmpresa;
  estadoEmpresa: EstadoVerificacion;
  estadoMiembro: string;
  roles: readonly string[];
}

/** Permisos efectivos de una pertenencia. Cualquier dato fuera de lo esperado → ningún permiso (falla cerrada). */
export function permisosEfectivos(e: EntradaPermisos): Set<Permiso> {
  const vacio = new Set<Permiso>();
  if (!esTipoEmpresa(e.tipo)) return vacio;
  if (!(ESTADOS_VERIFICACION as readonly string[]).includes(e.estadoEmpresa)) return vacio;
  if (e.estadoMiembro !== "activo") return vacio;
  const admitidos = permisosSegunEstado(e.tipo, e.estadoEmpresa);
  const resultado = new Set<Permiso>();
  for (const r of e.roles) {
    if (!esRolEmpresa(r) || !ROLES_POR_TIPO[e.tipo].includes(r)) continue; // rol inválido para el tipo: se ignora
    for (const p of PERMISOS_POR_ROL[r]) if (admitidos.includes(p)) resultado.add(p);
  }
  return resultado;
}

export function tienePermiso(e: EntradaPermisos, permiso: Permiso): boolean {
  return permisosEfectivos(e).has(permiso);
}

/** Política de aceptación de la transportista: ¿quién puede aceptar cargas para la empresa? */
export type PoliticaAceptacion = "chofer" | "despachante" | "ambos";
export function puedeAceptarComoChofer(politica: unknown): boolean {
  return politica === "chofer" || politica === "ambos";
}
export function puedeAceptarComoDespacho(politica: unknown): boolean {
  return politica === "despachante" || politica === "ambos";
}
