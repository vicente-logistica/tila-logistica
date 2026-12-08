import { motivoBloqueoCuenta } from "./estadoCuenta.ts";
import { idsDesdeQuery, MAX_CARGAS_PARADAS } from "./paradasServidor.ts";

/**
 * Datos de la OTRA PARTE de cada viaje, por el servidor (cierre de la lectura anon de nombre, teléfono y batería en `usuarios`).
 *
 * Antes el navegador leía `usuarios` con la clave pública (R01 admin, R03 historial-chofer, R04 historial-cliente, R07
 * panel-cliente) y cualquiera con esa clave podía listar nombre, teléfono y batería de todas las cuentas. Ahora:
 *
 *   GET /api/usuarios/contrapartes?cargas=1,2,3  (sesión firmada; el header x-user-id se ignora)
 *
 * Por cada carga pedida devuelve SOLO si quien pregunta es parte de ese viaje (o administrador):
 *   · cliente de la carga      → del chofer asignado: lo que ya mostraban panel-cliente e historial-cliente;
 *   · chofer asignado          → del cliente: nombre y teléfono (historial-chofer);
 *   · admin                    → del chofer asignado: nombre y batería (panel de administración).
 * Cargas ajenas, sin contraparte o inexistentes simplemente no aparecen. Columnas explícitas, nunca `*`.
 */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };
type Fila = Record<string, unknown>;

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_CARGAS_CONTRAPARTES = MAX_CARGAS_PARADAS;

export const COLUMNAS_CHOFER_PARA_CLIENTE = [
  "id", "nombre", "vehiculo", "tipo_vehiculo", "telefono", "bateria_nivel", "bateria_cargando", "ultima_senal_at", "online",
  "vehiculo_activo_id",
] as const;
export const COLUMNAS_CLIENTE_PARA_CHOFER = ["id", "nombre", "telefono"] as const;
export const COLUMNAS_CHOFER_PARA_ADMIN = ["id", "nombre", "bateria_nivel", "bateria_cargando", "ultima_senal_at"] as const;

interface Carga { id: number; cliente_id: string | null; chofer_id: string | null }

/** Para una carga, ¿de quién puede ver datos este usuario y qué columnas? `null` = de nadie. */
export function contraparteDe(u: { id: string; rol: string | null }, c: Carga):
  { usuarioId: string; columnas: readonly string[] } | null {
  const chofer = c.chofer_id ? String(c.chofer_id) : null;
  const cliente = c.cliente_id ? String(c.cliente_id) : null;
  if (u.rol === "admin") return chofer ? { usuarioId: chofer, columnas: COLUMNAS_CHOFER_PARA_ADMIN } : null;
  if (u.rol === "cliente") return cliente === u.id && chofer ? { usuarioId: chofer, columnas: COLUMNAS_CHOFER_PARA_CLIENTE } : null;
  if (u.rol === "chofer") return chofer === u.id && cliente ? { usuarioId: cliente, columnas: COLUMNAS_CLIENTE_PARA_CHOFER } : null;
  return null;
}

export async function procesarContrapartes(db: ClienteDb, userId: string, cargasQuery: string | null): Promise<Resultado> {
  if (!RE_UUID.test(userId)) return { status: 401, body: { error: "No autorizado" } };
  const ids = idsDesdeQuery(cargasQuery);
  if (!ids) return { status: 400, body: { error: `cargas inválidas (hasta ${MAX_CARGAS_CONTRAPARTES} números separados por coma)` } };

  const u = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).maybeSingle();
  if (u.error) return { status: 500, body: { error: "Error interno" } };
  if (!u.data || u.data.eliminado || String(u.data.id) !== userId) return { status: 401, body: { error: "No autorizado" } };
  { const bloqueo = motivoBloqueoCuenta(u.data, "en_curso"); if (bloqueo) return { status: 403, body: { error: bloqueo } }; }
  const yo = { id: userId, rol: u.data.rol ?? null };
  if (!["admin", "cliente", "chofer"].includes(String(yo.rol))) return { status: 403, body: { error: "No autorizado" } };
  if (ids.length === 0) return { status: 200, body: { usuario_id: userId, porCarga: {} } };

  const cg = await db.from("cargas").select("id, cliente_id, chofer_id").in("id", ids);
  if (cg.error) return { status: 500, body: { error: "Error al leer las cargas" } };

  const pedidos = new Map<string, { usuarioId: string; columnas: readonly string[] }>(); // carga → contraparte
  for (const c of (cg.data ?? []) as Carga[]) {
    const p = contraparteDe(yo, c);
    if (p && RE_UUID.test(p.usuarioId) && p.usuarioId !== userId) pedidos.set(String(c.id), p);
  }
  if (pedidos.size === 0) return { status: 200, body: { usuario_id: userId, porCarga: {} } };

  // Un rol pide siempre el mismo juego de columnas: una sola consulta. `rol` solo para descartar administradores.
  const columnas = [...pedidos.values()][0].columnas;
  const usuarioIds = [...new Set([...pedidos.values()].map((p) => p.usuarioId))];
  const us = await db.from("usuarios").select([...new Set([...columnas, "rol"])].join(", ")).in("id", usuarioIds);
  if (us.error) return { status: 500, body: { error: "Error al leer los usuarios" } };
  const porId = new Map<string, Fila>();
  for (const f of (us.data ?? []) as Fila[]) {
    if (f.rol === "admin") continue;
    const limpia: Fila = {};
    for (const col of columnas) limpia[col] = f[col] ?? null;
    porId.set(String(f.id), limpia);
  }

  const porCarga: Record<string, Fila> = {};
  for (const [cargaId, p] of pedidos) { const f = porId.get(p.usuarioId); if (f) porCarga[cargaId] = f; }
  return { status: 200, body: { usuario_id: userId, porCarga } };
}
