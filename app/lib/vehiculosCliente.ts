import type { VehiculoRow } from "./vehiculos";
import { leerPrivado } from "./sesionVencida";

/**
 * Lecturas de VEHÍCULOS y DOCUMENTACIÓN del navegador. Solo por rutas de servidor con sesión firmada
 * (GET /api/chofer/vehiculos, GET /api/cargas/vehiculos-cliente, GET /api/chofer/documentacion; ver vehiculosServidor.ts y
 * archivosPrivados.ts). Sin sesión válida NO hay datos ni alternativa anónima: se avisa "sesión vencida" (sesionVencida.ts).
 * Las URLs de documentos llegan FIRMADAS y vencen en minutos: no se guardan.
 */

/** Vehículos del chofer (R14). `null` = sin datos (sesión vencida o error): el panel queda vacío, como ante un error. */
export async function leerMisVehiculos(choferId: string): Promise<{ vehiculos: VehiculoRow[] } | null> {
  const r = await leerPrivado("/api/chofer/vehiculos", choferId);
  if (!r.ok || !Array.isArray(r.datos.vehiculos)) return null;
  return { vehiculos: r.datos.vehiculos as VehiculoRow[] };
}

/**
 * Vehículo activo del chofer (R15): sale de SUS vehículos, nunca de uno ajeno. `null` = no lo tiene; `undefined` = no se
 * pudo leer (sesión vencida o error): el panel no debe tomarlo como "sin vehículo" para sacar al chofer de línea.
 */
export async function leerVehiculoActivo(choferId: string, activoId: string | number): Promise<VehiculoRow | null | undefined> {
  const r = await leerMisVehiculos(choferId);
  if (!r) return undefined;
  return r.vehiculos.find((v) => String(v.id) === String(activoId)) ?? null;
}

export type VehiculoResumen = Pick<VehiculoRow, "id" | "marca" | "modelo" | "patente" | "tipo_vehiculo" | "anio">;

/** Vehículos activos de los choferes de los viajes del cliente (R16). */
export async function leerVehiculosDeMisViajes(clienteId: string): Promise<VehiculoResumen[] | null> {
  const r = await leerPrivado("/api/cargas/vehiculos-cliente", clienteId);
  if (!r.ok || !Array.isArray(r.datos.vehiculos)) return null;
  return r.datos.vehiculos as VehiculoResumen[];
}

/** Documentación del chofer (R11–R13) como mapa tipo → URL firmada (o el código de antecedentes). `null` = sin datos. */
export async function leerMiDocumentacion(choferId: string): Promise<Record<string, string> | null> {
  const r = await leerPrivado("/api/chofer/documentacion", choferId);
  if (!r.ok || !Array.isArray(r.datos.documentos)) return null;
  const mapa: Record<string, string> = {};
  for (const d of r.datos.documentos as Array<{ tipo: string; url: string | null }>) if (d.url) mapa[d.tipo] = d.url;
  return mapa;
}

/** Admin: documentación de un chofer (R10 y la verificación de aprobación). */
export async function leerDocumentacionChoferAdmin(choferId: string): Promise<Record<string, string> | null> {
  const r = await leerPrivado(`/api/admin/choferes/${encodeURIComponent(choferId)}/documentacion`);
  if (!r.ok || !Array.isArray(r.datos.documentos)) return null;
  const mapa: Record<string, string> = {};
  for (const d of r.datos.documentos as Array<{ tipo: string; url: string | null }>) if (d.url) mapa[d.tipo] = d.url;
  return mapa;
}

/** Admin: evidencias de un viaje con la foto firmada. */
export async function leerEvidenciasAdmin(cargaId: number | string): Promise<Array<Record<string, unknown>> | null> {
  const r = await leerPrivado(`/api/admin/evidencias?carga_id=${encodeURIComponent(String(cargaId))}`);
  if (!r.ok || !Array.isArray(r.datos.evidencias)) return null;
  return r.datos.evidencias as Array<Record<string, unknown>>;
}
