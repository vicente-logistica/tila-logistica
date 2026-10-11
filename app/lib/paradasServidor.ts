import { motivoBloqueoCuenta } from "./estadoCuenta.ts";
import { ESTADOS_EN_CURSO } from "./liberarViaje.ts";

/**
 * `paradas_viaje` por el SERVIDOR (cierre S6). Antes el navegador leía TODAS las paradas (direcciones de retiro y entrega de
 * cualquier viaje) y marcaba paradas completadas con la clave anon, sin control de quién lo hacía. Ahora:
 *   · GET  /api/cargas/paradas?ids=1,2  → solo paradas de cargas que el usuario puede ver;
 *   · POST /api/cargas/paradas/completar → solo el chofer asignado, con el viaje en curso.
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };

export const MAX_CARGAS_PARADAS = 200;
export const COLUMNAS_PARADA = "id, carga_id, orden, tipo, direccion, lat, lng, estado, completada_at";

interface Usuario { id: string; rol: string | null; eliminado?: boolean | null; estado_aprobacion?: string | null }
interface Carga { id: number; cliente_id: string | null; chofer_id: string | null; estado: string | null }

async function usuario(db: ClienteDb, userId: string | null): Promise<Usuario | null> {
  if (!userId) return null;
  const { data } = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).maybeSingle();
  return data ?? null;
}

/** ¿Puede este usuario ver las paradas de esta carga? */
export function puedeVerParadas(u: Usuario, c: Carga): boolean {
  if (u.rol === "admin") return true;
  if (u.rol === "cliente") return String(c.cliente_id) === String(u.id);
  if (u.rol === "chofer") {
    if (String(c.chofer_id) === String(u.id)) return true;
    // Carga DISPONIBLE (lo mismo que lista /api/cargas/disponibles): solo un chofer habilitado para aceptar.
    return c.estado === "pendiente" && c.chofer_id == null && motivoBloqueoCuenta(u, "nueva") === null;
  }
  return false;
}

export function idsDesdeQuery(valor: string | null): number[] | null {
  if (!valor) return [];
  const ids = [...new Set(valor.split(",").map((x) => x.trim()).filter(Boolean).map(Number))];
  if (ids.some((n) => !Number.isInteger(n) || n <= 0) || ids.length > MAX_CARGAS_PARADAS) return null;
  return ids;
}

export async function procesarLeerParadas(db: ClienteDb, userId: string | null, idsQuery: string | null): Promise<Resultado> {
  const u = await usuario(db, userId);
  if (!u) return { status: 401, body: { error: "No autorizado" } };
  const bloqueo = motivoBloqueoCuenta(u, "en_curso");
  if (bloqueo) return { status: 403, body: { error: bloqueo } };
  const ids = idsDesdeQuery(idsQuery);
  if (!ids) return { status: 400, body: { error: `ids inválidos (hasta ${MAX_CARGAS_PARADAS} números separados por coma)` } };
  if (ids.length === 0) return { status: 200, body: { paradas: [] } };

  const { data: cargas, error: e1 } = await db.from("cargas").select("id, cliente_id, chofer_id, estado").in("id", ids);
  if (e1) return { status: 500, body: { error: "Error al leer las cargas" } };
  const permitidas = (cargas ?? []).filter((c: Carga) => puedeVerParadas(u, c)).map((c: Carga) => c.id);
  if (permitidas.length === 0) return { status: 200, body: { paradas: [] } };

  const { data: paradas, error: e2 } = await db.from("paradas_viaje").select(COLUMNAS_PARADA)
    .in("carga_id", permitidas).order("carga_id", { ascending: true }).order("orden", { ascending: true });
  if (e2) return { status: 500, body: { error: "Error al leer las paradas" } };
  const orden = [...(paradas ?? [])].sort((a, b) => Number(a.carga_id) - Number(b.carga_id) || Number(a.orden) - Number(b.orden));
  return { status: 200, body: { paradas: orden } };
}

export async function procesarCompletarParada(db: ClienteDb, userId: string | null, body: unknown, ahora: Date = new Date()): Promise<Resultado> {
  const u = await usuario(db, userId);
  if (!u) return { status: 401, body: { error: "No autorizado" } };
  if (u.rol !== "chofer") return { status: 403, body: { error: "Prohibido: solo el chofer del viaje" } };
  // EN CURSO: un chofer suspendido termina su viaje; uno bloqueado o eliminado no.
  const bloqueo = motivoBloqueoCuenta(u, "en_curso");
  if (bloqueo) return { status: 403, body: { error: bloqueo } };

  const paradaId = Number((body as Record<string, unknown> | null)?.parada_id);
  if (!Number.isInteger(paradaId) || paradaId <= 0) return { status: 400, body: { error: "parada_id inválido" } };

  const { data: parada } = await db.from("paradas_viaje").select("id, carga_id, estado, completada_at").eq("id", paradaId).maybeSingle();
  if (!parada) return { status: 404, body: { error: "Parada no encontrada" } };
  const { data: carga } = await db.from("cargas").select("id, chofer_id, estado").eq("id", parada.carga_id).maybeSingle();
  if (!carga || String(carga.chofer_id) !== String(u.id)) return { status: 403, body: { error: "Prohibido: este viaje no te pertenece" } };
  if (!(ESTADOS_EN_CURSO as readonly string[]).includes(String(carga.estado))) {
    return { status: 422, body: { error: `El viaje no está en curso (estado "${carga.estado}").` } };
  }
  if (parada.estado === "completada") {
    return { status: 200, body: { ok: true, ya_completada: true, completada_at: parada.completada_at ?? null } };
  }

  const completadaAt = ahora.toISOString(); // hora del servidor, nunca la del navegador
  const { error } = await db.from("paradas_viaje").update({ estado: "completada", completada_at: completadaAt })
    .eq("id", paradaId).eq("carga_id", carga.id);
  if (error) return { status: 500, body: { error: "Error al completar la parada" } };
  return { status: 200, body: { ok: true, completada_at: completadaAt } };
}
