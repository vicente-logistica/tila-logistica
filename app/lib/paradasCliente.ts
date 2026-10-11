import { avisarSesionVencida } from "./sesionVencida";

/**
 * Paradas de viaje desde el navegador: SOLO por la API (cierre S6 de la lectura/escritura anon de `paradas_viaje`).
 * Identidad como el resto de las rutas de cargas (resolverUsuario: header de transición o sesión firmada según
 * TILA_AUTH_MODE). `null` = no se pudo leer: la pantalla conserva lo que ya mostraba.
 */
const LOTE = 200; // = MAX_CARGAS_PARADAS del servidor

export interface ParadaViaje {
  id: number; carga_id: number; orden: number; tipo: string; direccion: string;
  lat: number | null; lng: number | null; estado: string; completada_at: string | null;
}

export async function leerParadas(usuarioId: string | number, cargaIds: Array<string | number>): Promise<ParadaViaje[] | null> {
  const ids = [...new Set(cargaIds.map(String))];
  const out: ParadaViaje[] = [];
  for (let i = 0; i < ids.length; i += LOTE) {
    try {
      const res = await fetch(`/api/cargas/paradas?ids=${ids.slice(i, i + LOTE).join(",")}`, {
        headers: { "x-user-id": String(usuarioId) }, cache: "no-store", credentials: "same-origin",
      });
      if (res.status === 401) avisarSesionVencida();
      if (!res.ok) return null;
      const { paradas } = await res.json() as { paradas?: ParadaViaje[] };
      if (!Array.isArray(paradas)) return null;
      out.push(...paradas);
    } catch {
      return null;
    }
  }
  return out;
}

export async function completarParada(usuarioId: string | number, paradaId: number):
  Promise<{ ok: true; completada_at: string | null } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/cargas/paradas/completar", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "x-user-id": String(usuarioId) },
      body: JSON.stringify({ parada_id: paradaId }),
    });
    const datos = await res.json().catch(() => ({})) as { error?: string; completada_at?: string | null };
    if (res.status === 401) avisarSesionVencida();
    if (!res.ok) return { ok: false, error: datos.error ?? "No se pudo completar la parada" };
    return { ok: true, completada_at: datos.completada_at ?? null };
  } catch {
    return { ok: false, error: "Error de conexión" };
  }
}
