// Independiente del módulo de empresas: lo usan el chofer independiente y el cliente con el módulo apagado.
import { motivoBloqueoCuenta } from "./estadoCuenta.ts";
import { firmarReferencias, delChofer, SEGUNDOS_URL_FIRMADA, type AlmacenPrivado } from "./archivosPrivados.ts";

type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lecturas de VEHÍCULOS desde el servidor (pre-fase 5: cierre de `vehiculos_select_anon`).
 *
 * Hoy el navegador lee `vehiculos` con la clave anon (R14 GestionVehiculosChofer, R15 panel-chofer, R16 panel-cliente) y la
 * policy `vehiculos_select_anon` (USING true) deja leer TODOS los vehículos, con sus URLs de documentos. Estas funciones
 * reemplazan esas lecturas: la identidad sale de la SESIÓN FIRMADA (las rutas exigen la sesión estricta; el header x-user-id se
 * ignora) y cada consulta se limita a lo que esa cuenta ya ve hoy en su panel:
 *
 *   · chofer  → solo SUS vehículos (`chofer_id` = sesión). Los vehículos de empresa (fase 1: `chofer_id` NULL, `empresa_id`)
 *               nunca entran por acá; la fase 5 tendrá su propia ruta con permisos de empresa.
 *   · cliente → solo el vehículo ACTIVO de los choferes asignados a SUS viajes visibles, con 6 columnas (las mismas que pedía
 *               panel-cliente), y solo si el vehículo pertenece a ese chofer (un `vehiculo_activo_id` inconsistente no sirve
 *               para leer el vehículo de otro).
 *
 * Columnas EXPLÍCITAS (nunca `*`): las columnas de la fase 1 (`empresa_id`, `disponibilidad`) no salen al navegador.
 * Las respuestas incluyen `usuario_id` (el de la sesión) para que el navegador detecte una cookie de OTRA cuenta.
 */

/** Las columnas de `vehiculos` anteriores a la fase 1: lo mismo que devolvía `select("*")` hasta hoy. */
export const COLUMNAS_VEHICULO_CHOFER =
  "id, chofer_id, marca, modelo, anio, patente, color, tipo_vehiculo, capacidad_kg, cedula_verde_url, seguro_url, " +
  "seguro_vencimiento, vtv_rto_url, vtv_rto_vencimiento, foto_vehiculo_url, estado_validacion, motivo_rechazo, activo, " +
  "created_at, updated_at";

/** Lo que panel-cliente muestra del vehículo del chofer (R16). */
export const COLUMNAS_VEHICULO_CLIENTE = "id, marca, modelo, patente, tipo_vehiculo, anio";

/** Tope de choferes por consulta del cliente (una lista `in` acotada; un cliente real tiene muchos menos). */
export const MAX_CHOFERES_CLIENTE = 500;

type Resultado = { status: number; body: Record<string, unknown> };
const falla = (status: number, error: string): Resultado => ({ status, body: { error } });

async function cuentaDeSesion(db: ClienteDb, userId: string, rol: "chofer" | "cliente"):
  Promise<{ ok: true; vehiculo_activo_id: number | string | null } | { ok: false; r: Resultado }> {
  if (!RE_UUID.test(userId)) return { ok: false, r: falla(401, "No autorizado") };
  const u = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion, vehiculo_activo_id").eq("id", userId).maybeSingle();
  if (u.error) return { ok: false, r: falla(500, "Error interno") };
  if (!u.data || u.data.eliminado || String(u.data.id) !== userId) return { ok: false, r: falla(401, "No autorizado") };
  if (u.data.rol !== rol) return { ok: false, r: falla(403, "No autorizado") };
  // Cuenta bloqueada (bloqueo inmediato del admin, 2026-10-11): no opera ni lee.
  { const bloqueo = motivoBloqueoCuenta(u.data, "en_curso"); if (bloqueo) return { ok: false, r: falla(403, bloqueo) }; }
  return { ok: true, vehiculo_activo_id: u.data.vehiculo_activo_id ?? null };
}

/** Campos de `vehiculos` que referencian archivos (buckets privados): salen como URLs FIRMADAS de pocos minutos. */
export const CAMPOS_ARCHIVO_VEHICULO = ["cedula_verde_url", "seguro_url", "vtv_rto_url", "foto_vehiculo_url"] as const;

/**
 * GET /api/chofer/vehiculos — los vehículos del chofer de la sesión y su vehículo activo. Con `archivos`, las referencias a
 * documentos se devuelven firmadas (los buckets pasan a ser privados).
 */
export async function procesarMisVehiculos(db: ClienteDb, userId: string,
  archivos?: { almacen: AlmacenPrivado; base: string }): Promise<Resultado> {
  const c = await cuentaDeSesion(db, userId, "chofer");
  if (!c.ok) return c.r;
  const v = await db.from("vehiculos").select(COLUMNAS_VEHICULO_CHOFER).eq("chofer_id", userId).order("created_at", { ascending: true });
  if (v.error) return falla(500, "Error al cargar vehículos");
  // Defensa en profundidad: aunque la consulta ya filtra, nada ajeno sale de acá.
  let vehiculos = (v.data ?? []).filter((x: { chofer_id?: unknown }) => String(x.chofer_id) === userId);
  if (archivos) {
    const refs = vehiculos.flatMap((x: Record<string, unknown>) => CAMPOS_ARCHIVO_VEHICULO.map((c) => x[c] as string | null));
    const firmadas = await firmarReferencias(archivos.almacen, archivos.base, refs, SEGUNDOS_URL_FIRMADA, delChofer(userId));
    vehiculos = vehiculos.map((x: Record<string, unknown>) => {
      const y = { ...x };
      for (const c of CAMPOS_ARCHIVO_VEHICULO) if (typeof y[c] === "string" && y[c]) y[c] = (firmadas.get(y[c] as string) ?? y[c]) || null;
      return y;
    });
  }
  return { status: 200, body: { usuario_id: userId, vehiculos, vehiculo_activo_id: c.vehiculo_activo_id } };
}

/** GET /api/cargas/vehiculos-cliente — vehículo activo de los choferes asignados a los viajes visibles del cliente. */
export async function procesarVehiculosDeMisViajes(db: ClienteDb, userId: string): Promise<Resultado> {
  const c = await cuentaDeSesion(db, userId, "cliente");
  if (!c.ok) return c.r;

  const cg = await db.from("cargas").select("chofer_id, oculto_cliente").eq("cliente_id", userId);
  if (cg.error) return falla(500, "Error al cargar viajes");
  const choferIds = [...new Set(
    (cg.data ?? [])
      .filter((x: { chofer_id?: unknown; oculto_cliente?: unknown }) => x.oculto_cliente !== true && x.chofer_id && RE_UUID.test(String(x.chofer_id)))
      .map((x: { chofer_id: unknown }) => String(x.chofer_id)),
  )].slice(0, MAX_CHOFERES_CLIENTE);
  if (!choferIds.length) return { status: 200, body: { usuario_id: userId, vehiculos: [] } };

  const ch = await db.from("usuarios").select("id, rol, vehiculo_activo_id").in("id", choferIds);
  if (ch.error) return falla(500, "Error al cargar choferes");
  // vehículo activo → chofer dueño esperado
  const duenoPorVehiculo = new Map<string, string>();
  for (const x of ch.data ?? []) {
    if (x.rol === "chofer" && x.vehiculo_activo_id != null) duenoPorVehiculo.set(String(x.vehiculo_activo_id), String(x.id));
  }
  if (!duenoPorVehiculo.size) return { status: 200, body: { usuario_id: userId, vehiculos: [] } };

  const v = await db.from("vehiculos").select(`${COLUMNAS_VEHICULO_CLIENTE}, chofer_id`).in("id", [...duenoPorVehiculo.keys()]);
  if (v.error) return falla(500, "Error al cargar vehículos");
  const vehiculos = (v.data ?? [])
    .filter((x: { id: unknown; chofer_id?: unknown }) => x.chofer_id != null && duenoPorVehiculo.get(String(x.id)) === String(x.chofer_id))
    .map((x: Record<string, unknown>) => ({
      id: x.id, marca: x.marca ?? null, modelo: x.modelo ?? null, patente: x.patente ?? null,
      tipo_vehiculo: x.tipo_vehiculo ?? null, anio: x.anio ?? null,
    }));
  return { status: 200, body: { usuario_id: userId, vehiculos } };
}
