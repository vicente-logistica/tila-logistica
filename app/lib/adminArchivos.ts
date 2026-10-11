import { motivoBloqueoCuenta } from "./estadoCuenta.ts";
import { documentacionFirmada, firmarReferencias, deLaCarga, SEGUNDOS_URL_FIRMADA, type AlmacenPrivado } from "./archivosPrivados.ts";

/**
 * Lecturas del PANEL ADMIN de archivos privados: documentación de un chofer y evidencias de un viaje, con URLs firmadas.
 * Reemplazan las lecturas anon de `documentacion_chofer` (R10, aprobación) y de `viaje_evidencias` (fotos). La identidad sale
 * de la sesión firmada (las rutas exigen sesión estricta) y la cuenta debe ser `admin` en la base, no eliminada.
 */

type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Resultado = { status: number; body: Record<string, unknown> };
const falla = (status: number, error: string): Resultado => ({ status, body: { error } });
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function adminDeSesion(db: ClienteDb, userId: string): Promise<Resultado | null> {
  if (!RE_UUID.test(userId)) return falla(401, "No autorizado");
  const u = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).maybeSingle();
  if (u.error) return falla(500, "Error interno");
  if (!u.data || u.data.eliminado || String(u.data.id) !== userId) return falla(401, "No autorizado");
  if (u.data.rol !== "admin") return falla(403, "No autorizado");
  // Cuenta bloqueada (bloqueo inmediato del admin, 2026-10-11): no opera ni lee.
  { const bloqueo = motivoBloqueoCuenta(u.data, "en_curso"); if (bloqueo) return falla(403, bloqueo); }
  return null;
}

/** GET /api/admin/choferes/[id]/documentacion */
export async function procesarDocumentacionChoferAdmin(db: ClienteDb, almacen: AlmacenPrivado, base: string, userId: string,
  choferId: unknown): Promise<Resultado> {
  const err = await adminDeSesion(db, userId);
  if (err) return err;
  if (typeof choferId !== "string" || !RE_UUID.test(choferId)) return falla(400, "Chofer inválido");
  const d = await documentacionFirmada(db, almacen, base, choferId);
  if (!d.ok) return d.r;
  return { status: 200, body: { documentos: d.documentos } };
}

/** GET /api/admin/evidencias?carga_id= — evidencias de un viaje con la foto firmada. */
export async function procesarEvidenciasAdmin(db: ClienteDb, almacen: AlmacenPrivado, base: string, userId: string,
  cargaId: unknown): Promise<Resultado> {
  const err = await adminDeSesion(db, userId);
  if (err) return err;
  const id = Number(cargaId);
  if (!Number.isSafeInteger(id) || id <= 0) return falla(400, "carga_id inválido");
  const ev = await db.from("viaje_evidencias").select("*").eq("carga_id", id).order("created_at", { ascending: true });
  if (ev.error) return falla(500, "Error al cargar evidencias");
  const filas = (ev.data ?? []) as Array<Record<string, unknown> & { foto_url?: string | null }>;
  const firmadas = await firmarReferencias(almacen, base, filas.map((x) => x.foto_url ?? null), SEGUNDOS_URL_FIRMADA, deLaCarga(id));
  return {
    status: 200,
    body: { evidencias: filas.map((x) => ({ ...x, foto_url: x.foto_url ? ((firmadas.get(x.foto_url) ?? x.foto_url) || null) : null })) },
  };
}
