import { motivoBloqueoCuenta } from "./estadoCuenta.ts";
/**
 * ARCHIVOS PRIVADOS de choferes y vehículos (cierre de los buckets públicos `documentacion-choferes` y `vehiculos`).
 *
 * Hoy ambos buckets son públicos y `storage.objects` deja a anon/authenticated LEER, SUBIR y SOBRESCRIBIR cualquier archivo:
 * DNI, licencia, antecedentes, cédula verde, seguro, VTV, fotos de vehículos y fotos de evidencia de viajes.
 *
 * Diseño (sin migrar datos):
 *   · REFERENCIA: lo que se guarda en la base (`documentacion_chofer.url`, `vehiculos.*_url`, `viaje_evidencias.foto_url`)
 *     sigue siendo la URL con formato público `…/storage/v1/object/public/{bucket}/{ruta}`, como hasta hoy. Con el bucket
 *     privado esa URL deja de abrir el archivo: es solo un identificador del objeto. No hay que reescribir filas viejas.
 *   · LECTURA: el servidor, tras autorizar, convierte la referencia en una URL FIRMADA de pocos minutos.
 *   · SUBIDA: el servidor autoriza y entrega un token de subida firmada para UNA ruta fija (`{chofer}/{tipo}.{ext}` o
 *     `evidencias/{carga}/{prefijo}_{ts}.{ext}`); el navegador sube con `uploadToSignedUrl`. Sin token, nadie sube.
 *
 * Funciona igual con los buckets todavía públicos (paso A) y ya privados (paso B): por eso el código se despliega primero.
 */

export const BUCKETS_PRIVADOS = ["documentacion-choferes", "vehiculos"] as const;
export type BucketPrivado = (typeof BUCKETS_PRIVADOS)[number];

/** Vigencia de las URLs firmadas de lectura (segundos). */
export const SEGUNDOS_URL_FIRMADA = 600;

/** Tipos de archivo de un chofer (mismos que acepta POST /api/chofer/documentacion, sin el código de antecedentes). */
export const TIPOS_ARCHIVO_CHOFER = [
  "dni_frente", "dni_dorso", "licencia", "antecedentes_penales",
  "cedula_verde", "seguro", "vtv_rto",
  "foto_frente", "foto_lateral_izquierda", "foto_lateral_derecha", "foto_trasera",
] as const;

/** Prefijos de foto de evidencia que usa viaje-activo. */
export const PREFIJOS_EVIDENCIA = ["carga", "descarga"] as const;

const RE_EXT = /^[a-z0-9]{1,5}$/;
const RE_RUTA_SEGURA = /^[A-Za-z0-9._\/-]+$/;

/** Extensión saneada (minúsculas, 1–5 alfanuméricos); si no sirve, `bin`/`jpg` según el caso. */
export function extensionSegura(ext: unknown, porDefecto = "bin"): string {
  const e = String(ext ?? "").toLowerCase().replace(/^\./, "");
  return RE_EXT.test(e) ? e : porDefecto;
}

/** URL de referencia (formato público) para guardar en la base. `base` = NEXT_PUBLIC_SUPABASE_URL. */
export function urlReferencia(base: string, bucket: BucketPrivado, ruta: string): string {
  return `${base.replace(/\/+$/, "")}/storage/v1/object/public/${bucket}/${ruta}`;
}

/**
 * Bucket y ruta de una referencia. `null` si no es una URL de Storage de ESTE proyecto, el bucket no es privado o la ruta
 * tiene segmentos raros (`..`, vacíos). Las referencias viejas tienen exactamente este formato (getPublicUrl).
 */
export function refDesdeUrl(url: unknown, base: string): { bucket: BucketPrivado; ruta: string } | null {
  if (typeof url !== "string" || !url) return null;
  try {
    // `new URL` normaliza "a/../b": se rechaza ANTES, sobre el texto crudo (también codificado), para que una referencia
    // nunca apunte a otra ruta que la escrita.
    let crudo = url.split(/[?#]/)[0];
    try { crudo = decodeURIComponent(crudo); } catch { return null; }
    if (/(^|\/)\.{1,2}(\/|$)/.test(crudo.replace(/^[a-z]+:\/\/[^/]+/i, ""))) return null;
    const u = new URL(url);
    if (u.host !== new URL(base).host) return null;
    const pref = "/storage/v1/object/public/";
    if (!u.pathname.startsWith(pref)) return null;
    const resto = decodeURIComponent(u.pathname.slice(pref.length));
    const i = resto.indexOf("/");
    if (i <= 0) return null;
    const bucket = resto.slice(0, i);
    const ruta = resto.slice(i + 1);
    if (!(BUCKETS_PRIVADOS as readonly string[]).includes(bucket)) return null;
    if (!ruta || !RE_RUTA_SEGURA.test(ruta) || ruta.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
    return { bucket: bucket as BucketPrivado, ruta };
  } catch {
    return null;
  }
}

/** Acceso a Storage (en la ruta: supabase.storage con service_role; en los tests, un doble). */
export interface AlmacenPrivado {
  firmarLecturas(bucket: BucketPrivado, rutas: string[], segundos: number): Promise<Map<string, string>>;
  firmarSubida(bucket: BucketPrivado, ruta: string, reemplazar: boolean): Promise<{ token: string } | null>;
}

/**
 * Convierte referencias en URLs firmadas. Lo que no es una referencia de un bucket privado se devuelve tal cual (p. ej.
 * el código de antecedentes). Si la firma falla, devuelve la referencia: el archivo no se abre, pero "hay documento"
 * sigue siendo verdadero (los paneles usan la presencia para habilitar al chofer).
 */
export async function firmarReferencias(almacen: AlmacenPrivado, base: string, urls: Array<string | null | undefined>,
  segundos = SEGUNDOS_URL_FIRMADA, permitida: (r: { bucket: BucketPrivado; ruta: string }) => boolean = () => true): Promise<Map<string, string>> {
  const porBucket = new Map<BucketPrivado, Set<string>>();
  for (const url of urls) {
    const r = refDesdeUrl(url, base);
    // Solo se firma lo que pertenece al dueño del registro (una fila vieja que apunte al archivo de OTRO no sirve para leerlo).
    if (!r || !permitida(r)) continue;
    if (!porBucket.has(r.bucket)) porBucket.set(r.bucket, new Set());
    porBucket.get(r.bucket)!.add(r.ruta);
  }
  const firmadas = new Map<string, string>();
  for (const [bucket, rutas] of porBucket) {
    let m = new Map<string, string>();
    try { m = await almacen.firmarLecturas(bucket, [...rutas], segundos); } catch { /* queda la referencia */ }
    for (const ruta of rutas) {
      const f = m.get(ruta);
      if (f) firmadas.set(urlReferencia(base, bucket, ruta), f);
    }
  }
  const out = new Map<string, string>();
  for (const url of urls) {
    if (typeof url !== "string" || !url) continue;
    const r = refDesdeUrl(url, base);
    // Referencia AJENA: vacío (ni firmada ni cruda: con el bucket todavía público, la cruda abriría el archivo de otro).
    if (r && !permitida(r)) { out.set(url, ""); continue; }
    out.set(url, r ? (firmadas.get(urlReferencia(base, r.bucket, r.ruta)) ?? url) : url);
  }
  return out;
}

type Resultado = { status: number; body: Record<string, unknown> };
const falla = (status: number, error: string): Resultado => ({ status, body: { error } });

/** Dueño de un archivo de chofer: sus documentos viven en `{chofer}/…` (en cualquiera de los dos buckets). */
export const delChofer = (choferId: string) => (r: { ruta: string }) => r.ruta.startsWith(`${choferId}/`);

/** Fotos de evidencia de UNA carga: `documentacion-choferes/evidencias/{carga}/…`. */
export const deLaCarga = (cargaId: number | string) => (r: { bucket: string; ruta: string }) =>
  r.bucket === "documentacion-choferes" && r.ruta.startsWith(`evidencias/${cargaId}/`);

/** Base de datos mínima (supabase-js con service_role o el doble de los tests). */
type ClienteDb = { from: (tabla: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function choferDeSesion(db: ClienteDb, userId: string): Promise<Resultado | null> {
  if (!RE_UUID.test(userId)) return falla(401, "No autorizado");
  const u = await db.from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).maybeSingle();
  if (u.error) return falla(500, "Error interno");
  if (!u.data || u.data.eliminado || String(u.data.id) !== userId) return falla(401, "No autorizado");
  if (u.data.rol !== "chofer") return falla(403, "No autorizado");
  // Cuenta bloqueada (bloqueo inmediato del admin, 2026-10-11): no opera ni lee.
  { const bloqueo = motivoBloqueoCuenta(u.data, "en_curso"); if (bloqueo) return falla(403, bloqueo); }
  return null;
}

/**
 * POST /api/chofer/archivos/subida — body { tipo, bucket, ext }. Token de subida firmada para `{chofer}/{tipo}.{ext}`
 * (la MISMA ruta que usaba el navegador: reemplaza el archivo anterior de ese tipo). El chofer sale de la sesión.
 */
export async function procesarSubidaArchivoChofer(db: ClienteDb, almacen: AlmacenPrivado, base: string, userId: string,
  body: unknown): Promise<Resultado> {
  const b = (body ?? {}) as Record<string, unknown>;
  const tipo = String(b.tipo ?? "");
  const bucket = String(b.bucket ?? "");
  if (!(TIPOS_ARCHIVO_CHOFER as readonly string[]).includes(tipo)) return falla(400, "Tipo de archivo inválido.");
  if (!(BUCKETS_PRIVADOS as readonly string[]).includes(bucket)) return falla(400, "Destino inválido.");
  const err = await choferDeSesion(db, userId);
  if (err) return err;
  const ruta = `${userId}/${tipo}.${extensionSegura(b.ext)}`;
  const s = await almacen.firmarSubida(bucket as BucketPrivado, ruta, true);
  if (!s) return falla(500, "No se pudo preparar la subida.");
  return { status: 200, body: { bucket, ruta, token: s.token, referencia: urlReferencia(base, bucket as BucketPrivado, ruta) } };
}

/** Estados en los que el chofer registra evidencias (los mismos que POST /api/cargas/evidencia). */
export const ESTADOS_EVIDENCIA = ["Chofer asignado", "En camino", "Carga retirada", "En ruta", "Descarga completada"];

/**
 * POST /api/cargas/evidencia/subida — body { carga_id, prefijo, ext }. Solo el chofer ASIGNADO a la carga y en un estado
 * operativo. Ruta `evidencias/{carga}/{prefijo}_{ms}.{ext}` en `documentacion-choferes`, sin reemplazar archivos.
 */
export async function procesarSubidaEvidencia(db: ClienteDb, almacen: AlmacenPrivado, base: string, userId: string,
  body: unknown, ahora: number = Date.now()): Promise<Resultado> {
  const b = (body ?? {}) as Record<string, unknown>;
  const cargaId = Number(b.carga_id);
  const prefijo = String(b.prefijo ?? "");
  if (!Number.isSafeInteger(cargaId) || cargaId <= 0) return falla(400, "carga_id inválido.");
  if (!(PREFIJOS_EVIDENCIA as readonly string[]).includes(prefijo)) return falla(400, "Tipo de foto inválido.");
  const err = await choferDeSesion(db, userId);
  if (err) return err;
  const c = await db.from("cargas").select("id, chofer_id, estado").eq("id", cargaId).maybeSingle();
  if (c.error) return falla(500, "Error interno");
  if (!c.data) return falla(404, "Carga no encontrada.");
  if (String(c.data.chofer_id) !== userId) return falla(403, "No sos el chofer de esta carga.");
  if (!ESTADOS_EVIDENCIA.includes(String(c.data.estado))) return falla(409, "La carga no está en un estado operativo.");
  const ruta = `evidencias/${cargaId}/${prefijo}_${ahora}.${extensionSegura(b.ext, "jpg")}`;
  const s = await almacen.firmarSubida("documentacion-choferes", ruta, false);
  if (!s) return falla(500, "No se pudo preparar la subida.");
  return { status: 200, body: { bucket: "documentacion-choferes", ruta, token: s.token, referencia: urlReferencia(base, "documentacion-choferes", ruta) } };
}

/** La referencia de una foto de evidencia debe ser de ESA carga (POST /api/cargas/evidencia). */
export function esReferenciaEvidencia(url: unknown, base: string, cargaId: number | string): boolean {
  const r = refDesdeUrl(url, base);
  return !!r && r.bucket === "documentacion-choferes" && r.ruta.startsWith(`evidencias/${cargaId}/`);
}

/** Documentación del chofer con URLs firmadas (lectura propia o del admin). */
export async function documentacionFirmada(db: ClienteDb, almacen: AlmacenPrivado, base: string, choferId: string):
  Promise<{ ok: true; documentos: Array<{ tipo: string; url: string | null }> } | { ok: false; r: Resultado }> {
  const d = await db.from("documentacion_chofer").select("tipo, url").eq("chofer_id", choferId);
  if (d.error) return { ok: false, r: falla(500, "Error al cargar la documentación") };
  const filas = (d.data ?? []) as Array<{ tipo: string; url: string | null }>;
  const firmadas = await firmarReferencias(almacen, base, filas.filter((x) => x.tipo !== "antecedentes_codigo").map((x) => x.url),
    SEGUNDOS_URL_FIRMADA, delChofer(choferId));
  return {
    ok: true,
    documentos: filas.map((x) => ({
      tipo: x.tipo,
      url: x.tipo === "antecedentes_codigo" ? (x.url ?? null) : (x.url ? ((firmadas.get(x.url) ?? x.url) || null) : null),
    })),
  };
}

/** GET /api/chofer/documentacion — la documentación del chofer de la sesión. */
export async function procesarMiDocumentacion(db: ClienteDb, almacen: AlmacenPrivado, base: string, userId: string): Promise<Resultado> {
  const err = await choferDeSesion(db, userId);
  if (err) return err;
  const d = await documentacionFirmada(db, almacen, base, userId);
  if (!d.ok) return d.r;
  return { status: 200, body: { usuario_id: userId, documentos: d.documentos } };
}
