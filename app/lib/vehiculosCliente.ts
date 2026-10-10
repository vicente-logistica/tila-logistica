import { supabase } from "./supabase";
import type { VehiculoRow } from "./vehiculos";

/**
 * Lecturas de vehículos del NAVEGADOR (pre-fase 5). Piden los datos a rutas de servidor con sesión firmada
 * (GET /api/chofer/vehiculos y GET /api/cargas/vehiculos-cliente; ver lib/vehiculosServidor.ts).
 *
 * TRANSICIÓN: mientras haya usuarios sin cookie de sesión (sesiones anteriores a TILA_SESSION_SECRET), si el servidor
 * responde 401/403 o la cookie es de OTRA cuenta, se usa la lectura anon de siempre (`lecturaAnonTransicion*`), que hoy
 * funciona porque la policy `vehiculos_select_anon` sigue abierta. Es el ÚNICO lugar del navegador que lee `vehiculos`
 * (lo verifica un test). Al cerrar la policy se borran las funciones `lecturaAnonTransicion*` en el mismo cambio
 * (ver docs/seguridad/04-VEHICULOS-SERVIDOR.md).
 */

export type OrigenLectura = "servidor" | "transicion";

const RECHAZOS_SESION = new Set([401, 403]);

async function pedir(url: string): Promise<{ status: number; datos: Record<string, unknown> | null }> {
  try {
    const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    const datos = await res.json().catch(() => null);
    return { status: res.status, datos };
  } catch {
    return { status: 0, datos: null };
  }
}

/** Vehículos del chofer (R14). `null` = error (el panel queda como ante un error de hoy: lista vacía). */
export async function leerMisVehiculos(choferId: string):
  Promise<{ vehiculos: VehiculoRow[]; origen: OrigenLectura } | null> {
  const r = await pedir("/api/chofer/vehiculos");
  if (r.status === 200 && r.datos && String(r.datos.usuario_id) === String(choferId) && Array.isArray(r.datos.vehiculos)) {
    return { vehiculos: r.datos.vehiculos as VehiculoRow[], origen: "servidor" };
  }
  if (RECHAZOS_SESION.has(r.status) || (r.status === 200 && r.datos && String(r.datos.usuario_id) !== String(choferId))) {
    const vehiculos = await lecturaAnonTransicionMisVehiculos(choferId);
    return vehiculos ? { vehiculos, origen: "transicion" } : null;
  }
  return null;
}

/** Vehículo activo del chofer (R15): sale de la misma lista, nunca de un vehículo ajeno. */
export async function leerVehiculoActivo(choferId: string, activoId: string | number):
  Promise<VehiculoRow | null> {
  const r = await pedir("/api/chofer/vehiculos");
  if (r.status === 200 && r.datos && String(r.datos.usuario_id) === String(choferId) && Array.isArray(r.datos.vehiculos)) {
    return (r.datos.vehiculos as VehiculoRow[]).find((v) => String(v.id) === String(activoId)) ?? null;
  }
  if (RECHAZOS_SESION.has(r.status) || (r.status === 200 && r.datos && String(r.datos.usuario_id) !== String(choferId))) {
    return lecturaAnonTransicionVehiculoPorId(activoId);
  }
  return null;
}

export type VehiculoResumen = Pick<VehiculoRow, "id" | "marca" | "modelo" | "patente" | "tipo_vehiculo" | "anio">;

/** Vehículos activos de los choferes de los viajes del cliente (R16). */
export async function leerVehiculosDeMisViajes(clienteId: string, vehiculoIds: Array<string | number>):
  Promise<VehiculoResumen[] | null> {
  const r = await pedir("/api/cargas/vehiculos-cliente");
  if (r.status === 200 && r.datos && String(r.datos.usuario_id) === String(clienteId) && Array.isArray(r.datos.vehiculos)) {
    return r.datos.vehiculos as VehiculoResumen[];
  }
  if (RECHAZOS_SESION.has(r.status) || (r.status === 200 && r.datos && String(r.datos.usuario_id) !== String(clienteId))) {
    return lecturaAnonTransicionVehiculosPorId(vehiculoIds);
  }
  return null;
}

// ── TRANSICIÓN: lecturas anon idénticas a las anteriores. Borrar al cerrar `vehiculos_select_anon`. ─────────────────────

async function lecturaAnonTransicionMisVehiculos(choferId: string): Promise<VehiculoRow[] | null> {
  const { data, error } = await supabase.from("vehiculos").select("*").eq("chofer_id", choferId).order("created_at", { ascending: true });
  return error ? null : ((data as VehiculoRow[] | null) ?? []);
}

async function lecturaAnonTransicionVehiculoPorId(activoId: string | number): Promise<VehiculoRow | null> {
  const { data } = await supabase.from("vehiculos").select("*").eq("id", activoId).single();
  return (data as VehiculoRow | null) ?? null;
}

async function lecturaAnonTransicionVehiculosPorId(vehiculoIds: Array<string | number>): Promise<VehiculoResumen[] | null> {
  if (!vehiculoIds.length) return [];
  const { data, error } = await supabase.from("vehiculos").select("id, marca, modelo, patente, tipo_vehiculo, anio").in("id", vehiculoIds);
  return error ? null : ((data as VehiculoResumen[] | null) ?? []);
}
