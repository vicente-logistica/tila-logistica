import { leerPrivado } from "./sesionVencida";

/**
 * Datos de la otra parte de cada viaje (nombre, teléfono, batería) desde el navegador: SOLO por GET /api/usuarios/contrapartes
 * con la sesión firmada (ya no con la clave pública). Devuelve un mapa carga → usuario; `null` = no se pudo leer (sesión vencida
 * o error): la pantalla conserva lo que ya mostraba.
 */
const LOTE = 200; // = MAX_CARGAS_CONTRAPARTES del servidor

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Contraparte = Record<string, any>;

export async function leerContrapartes(usuarioId: string | number, cargaIds: Array<string | number>):
  Promise<Record<string, Contraparte> | null> {
  const ids = [...new Set(cargaIds.map(String))];
  const out: Record<string, Contraparte> = {};
  for (let i = 0; i < ids.length; i += LOTE) {
    const r = await leerPrivado(`/api/usuarios/contrapartes?cargas=${ids.slice(i, i + LOTE).join(",")}`, String(usuarioId));
    if (!r.ok || !r.datos.porCarga || typeof r.datos.porCarga !== "object") return null;
    Object.assign(out, r.datos.porCarga as Record<string, Contraparte>);
  }
  return out;
}

/** Usuarios distintos de un mapa carga → usuario. */
export const usuariosDe = (porCarga: Record<string, Contraparte>): Contraparte[] =>
  [...new Map(Object.values(porCarga).map((u) => [String(u.id), u])).values()];
