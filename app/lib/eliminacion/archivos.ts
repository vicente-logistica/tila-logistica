/**
 * Borrado EFECTIVO de archivos de Storage para la eliminación de cuentas (SOLO SERVIDOR, service_role).
 *
 * `storage.objects` no admite DELETE por SQL (trigger protect_delete de Supabase): la función SQL devuelve las
 * referencias y este módulo las borra con la API de Storage y VERIFICA que ya no estén (listando la carpeta).
 *
 * Además barre la carpeta del usuario (`{usuario}/…`) en los buckets privados: así se borran también archivos
 * huérfanos (reemplazados o subidos sin quedar referenciados en la base).
 *
 * Lo que no se pudo borrar o verificar queda en `pendientes` (se guarda en la solicitud y se reintenta desde el panel).
 * Las referencias que no son de los buckets de este proyecto quedan en `no_reconocidas` (revisión manual).
 */
import { refDesdeUrl, BUCKETS_PRIVADOS, type BucketPrivado } from "../archivosPrivados.ts";
import { RE_UUID } from "./reglas.ts";

export interface EntradaListado { name: string; id: string | null }

/** Acceso mínimo a Storage (supabase.storage con service_role en el servidor; un doble en los tests). */
export interface AlmacenBorrado {
  eliminar(bucket: BucketPrivado, rutas: string[]): Promise<{ error: string | null }>;
  /** Entradas directas de una carpeta (`id === null` = subcarpeta). `null` si el listado falló. */
  listar(bucket: BucketPrivado, carpeta: string): Promise<EntradaListado[] | null>;
}

export interface ResultadoBorrado {
  borrados: number;
  pendientes: string[];
  no_reconocidas: string[];
}

const LOTE = 100;
const PROFUNDIDAD_MAXIMA = 4;

function separar(ruta: string): { carpeta: string; nombre: string } {
  const i = ruta.lastIndexOf("/");
  return i < 0 ? { carpeta: "", nombre: ruta } : { carpeta: ruta.slice(0, i), nombre: ruta.slice(i + 1) };
}

async function listarRecursivo(almacen: AlmacenBorrado, bucket: BucketPrivado, carpeta: string, nivel = 0): Promise<string[] | null> {
  const entradas = await almacen.listar(bucket, carpeta);
  if (!entradas) return null;
  const rutas: string[] = [];
  for (const e of entradas) {
    if (!e?.name || e.name === "." || e.name === ".." || e.name.includes("/")) continue;
    const ruta = `${carpeta}/${e.name}`;
    if (e.id === null) {
      if (nivel >= PROFUNDIDAD_MAXIMA) return null; // estructura inesperada: no se asume nada
      const hijas = await listarRecursivo(almacen, bucket, ruta, nivel + 1);
      if (!hijas) return null;
      rutas.push(...hijas);
    } else {
      rutas.push(ruta);
    }
  }
  return rutas;
}

/** ¿La ruta sigue existiendo? `null` = no se pudo verificar. */
async function existe(almacen: AlmacenBorrado, bucket: BucketPrivado, ruta: string): Promise<boolean | null> {
  const { carpeta, nombre } = separar(ruta);
  const entradas = await almacen.listar(bucket, carpeta);
  if (!entradas) return null;
  return entradas.some((e) => e?.name === nombre && e.id !== null);
}

async function borrarYVerificar(almacen: AlmacenBorrado, bucket: BucketPrivado, rutas: string[]): Promise<{ ok: string[]; fallidas: string[] }> {
  const ok: string[] = [];
  const fallidas: string[] = [];
  for (let i = 0; i < rutas.length; i += LOTE) {
    const lote = rutas.slice(i, i + LOTE);
    // El resultado del remove no alcanza: lo que decide es la verificación posterior.
    try { await almacen.eliminar(bucket, lote); } catch { /* se verifica abajo */ }
    for (const ruta of lote) {
      let sigue: boolean | null = null;
      try { sigue = await existe(almacen, bucket, ruta); } catch { sigue = null; }
      // Solo cuenta como borrado si la verificación confirma que YA NO está.
      if (sigue === false) ok.push(ruta);
      else fallidas.push(ruta);
    }
  }
  return { ok, fallidas };
}

/**
 * Borra las referencias (URLs con formato de Storage de este proyecto) y, si se pasa `usuarioId`, todo lo que quede en
 * la carpeta `{usuarioId}/` de cada bucket privado. Nunca lanza: lo que falla queda en `pendientes`.
 */
export async function borrarArchivos(
  almacen: AlmacenBorrado, base: string, referencias: readonly unknown[], usuarioId?: string | null,
): Promise<ResultadoBorrado> {
  const porBucket = new Map<BucketPrivado, Set<string>>();
  const noReconocidas: string[] = [];
  const urlDe = new Map<string, string>(); // bucket/ruta → referencia original (para devolverla tal cual si falla)

  for (const ref of referencias) {
    if (typeof ref !== "string" || !ref) continue;
    const r = refDesdeUrl(ref, base);
    if (!r) { noReconocidas.push(ref); continue; }
    if (!porBucket.has(r.bucket)) porBucket.set(r.bucket, new Set());
    porBucket.get(r.bucket)!.add(r.ruta);
    urlDe.set(`${r.bucket}/${r.ruta}`, ref);
  }

  const pendientes: string[] = [];
  let borrados = 0;

  if (usuarioId && RE_UUID.test(usuarioId)) {
    for (const bucket of BUCKETS_PRIVADOS) {
      const encontradas = await listarRecursivo(almacen, bucket, usuarioId).catch(() => null);
      if (!encontradas) { pendientes.push(`storage://${bucket}/${usuarioId}/`); continue; }
      if (!porBucket.has(bucket)) porBucket.set(bucket, new Set());
      for (const ruta of encontradas) porBucket.get(bucket)!.add(ruta);
    }
  }

  for (const [bucket, rutas] of porBucket) {
    const { ok, fallidas } = await borrarYVerificar(almacen, bucket, [...rutas]);
    borrados += ok.length;
    for (const ruta of fallidas) pendientes.push(urlDe.get(`${bucket}/${ruta}`) ?? `storage://${bucket}/${ruta}`);
  }

  return { borrados, pendientes, no_reconocidas: noReconocidas };
}

/** Convierte un pendiente `storage://bucket/ruta` en una URL de referencia procesable por borrarArchivos. */
export function normalizarPendientes(pendientes: readonly unknown[], base: string): { referencias: string[]; carpetas: Array<{ bucket: BucketPrivado; usuario: string }> } {
  const referencias: string[] = [];
  const carpetas: Array<{ bucket: BucketPrivado; usuario: string }> = [];
  const raiz = base.replace(/\/+$/, "");
  for (const p of pendientes) {
    if (typeof p !== "string") continue;
    const m = /^storage:\/\/([^/]+)\/(.+)$/.exec(p);
    if (!m) { referencias.push(p); continue; }
    const bucket = m[1] as BucketPrivado;
    if (!(BUCKETS_PRIVADOS as readonly string[]).includes(bucket)) continue;
    const ruta = m[2];
    const carpeta = /^([0-9a-f-]{36})\/$/i.exec(ruta);
    if (carpeta && RE_UUID.test(carpeta[1])) carpetas.push({ bucket, usuario: carpeta[1] });
    else referencias.push(`${raiz}/storage/v1/object/public/${bucket}/${ruta}`);
  }
  return { referencias, carpetas };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ClienteStorage = { storage: { from: (bucket: string) => any } };

/** AlmacenBorrado sobre supabase.storage (cliente service_role). */
export function almacenBorradoSupabase(db: ClienteStorage): AlmacenBorrado {
  return {
    async eliminar(bucket, rutas) {
      const { error } = await db.storage.from(bucket).remove(rutas);
      return { error: error ? String(error.message ?? error) : null };
    },
    async listar(bucket, carpeta) {
      const { data, error } = await db.storage.from(bucket).list(carpeta, { limit: 1000 });
      if (error || !Array.isArray(data)) return null;
      return data.map((e: { name: string; id: string | null }) => ({ name: e.name, id: e.id ?? null }));
    },
  };
}
