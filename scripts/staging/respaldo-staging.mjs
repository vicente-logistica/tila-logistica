// Respaldo LÓGICO de STAGING por la API (100 % SOLO LECTURA: GET de tablas, list/download de Storage). Complementa a pg_dump:
// pg_dump no incluye los archivos de Storage, y en esta máquina no hay pg_dump/psql/CLI/Docker.
//
//   node --env-file=.env.staging scripts/staging/respaldo-staging.mjs --plan                       (sin red: explica qué haría)
//   node --env-file=.env.staging scripts/staging/respaldo-staging.mjs --destino=<carpeta FUERA del repo> --confirmar=<ref>.supabase.co
//
// Qué guarda en <destino>/respaldo-staging-<fecha>/:
//   tablas/<tabla>.json      todas las filas de cada tabla expuesta por PostgREST (paginado, orden estable)
//   storage/<bucket>/<ruta>   todos los objetos de cada bucket (descarga con service_role)
//   esquema-openapi.json     tablas y columnas tal como las expone la API (la estructura completa sale de LEER-ESQUEMA-PRODUCCION.sql)
//   MANIFIESTO.json          conteos, tamaños y SHA-256 de cada archivo (verificación de integridad)
// NO guarda: funciones, triggers, policies, grants, cron (→ LEER-ESQUEMA-PRODUCCION.sql), ni usuarios de Supabase Auth (TILA no los usa).
//
// Seguridad: guardas anti-producción (guardas.mjs) + --confirmar con el host exacto; el destino debe estar FUERA del repositorio
// (los datos no deben terminar en git); nunca imprime claves ni contenido de filas, solo nombres y conteos.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { asegurarNoProduccion } from "./guardas.mjs";

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PAGINA = 1000;
const BUCKETS = ["documentacion-choferes", "vehiculos"];

export function parsearArgs(argv) {
  const r = { plan: false, destino: null, confirmar: null, errores: [] };
  for (const a of argv) {
    if (a === "--plan") r.plan = true;
    else if (a.startsWith("--destino=")) r.destino = a.slice(10);
    else if (a.startsWith("--confirmar=")) r.confirmar = a.slice(12);
    else r.errores.push(`argumento desconocido: ${a}`);
  }
  if (!r.plan && !r.destino) r.errores.push("falta --destino=<carpeta fuera del repo> (o usar --plan)");
  if (!r.plan && !r.confirmar) r.errores.push("falta --confirmar=<ref>.supabase.co");
  return r;
}

/** El destino debe ser absoluto y estar fuera del repositorio (y de cualquier worktree, que vive dentro de .claude/). */
export function validarDestino(destino, raiz = RAIZ) {
  if (!destino || !isAbsolute(destino)) return "el destino debe ser una ruta absoluta";
  const rel = relative(resolve(raiz), resolve(destino));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return "el destino está DENTRO del repositorio: elegir una carpeta fuera";
  return null;
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

async function main() {
  const args = parsearArgs(process.argv.slice(2));
  if (args.errores.length) { for (const e of args.errores) console.error(`[uso] ${e}`); return 3; }
  const url = (process.env.STAGING_SUPABASE_URL ?? "").replace(/\/$/, "");
  const { host } = asegurarNoProduccion(url, { etiqueta: "STAGING_SUPABASE_URL" });
  if (args.plan) {
    console.log(`[plan] Respaldo de ${host}: GET de cada tabla de PostgREST (páginas de ${PAGINA}), descarga de ${BUCKETS.join(", ")}, manifiesto con SHA-256.`);
    console.log("[plan] Sin red en este modo. Para ejecutar: --destino=<carpeta fuera del repo> --confirmar=" + host);
    return 0;
  }
  if (args.confirmar !== host) { console.error(`[guarda] --confirmar no coincide con el host configurado. Abortado.`); return 2; }
  const err = validarDestino(args.destino);
  if (err) { console.error(`[guarda] ${err}. Abortado.`); return 2; }
  const k = process.env.STAGING_SERVICE_ROLE_KEY;
  if (!k) { console.error("[guarda] falta STAGING_SERVICE_ROLE_KEY"); return 2; }
  return ejecutarRespaldo({ url, clave: k, host, destino: args.destino, prefijo: "respaldo-staging", buckets: BUCKETS });
}

/**
 * Núcleo del respaldo (solo lectura), compartido con scripts/produccion/respaldo-produccion.mjs.
 * buckets: lista fija, o null para respaldar TODOS los buckets del proyecto.
 */
export async function ejecutarRespaldo({ url, clave: k, host, destino, prefijo, buckets }) {
  const h = { apikey: k, Authorization: `Bearer ${k}` };

  const sello = new Date().toISOString().replace(/[:.]/g, "-");
  const base = join(destino, `${prefijo}-${sello}`);
  if (existsSync(base)) { console.error("[guarda] la carpeta de destino ya existe"); return 2; }
  mkdirSync(join(base, "tablas"), { recursive: true });
  const manifiesto = { proyecto: host, generado_utc: new Date().toISOString(), tablas: {}, storage: {}, errores: [] };
  const guardar = (rel, buf) => {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, buf);
    return { bytes: buf.length, sha256: sha(buf) };
  };

  const r = await fetch(`${url}/rest/v1/`, { headers: h });
  if (!r.ok) { console.error(`[error] esquema OpenAPI HTTP ${r.status}`); return 1; }
  const spec = await r.json();
  const esquema = Object.fromEntries(Object.entries(spec.definitions ?? {}).map(([t, d]) => [t, Object.keys(d.properties ?? {})]));
  manifiesto["esquema-openapi.json"] = guardar("esquema-openapi.json", Buffer.from(JSON.stringify(esquema, null, 2)));

  for (const [tabla, cols] of Object.entries(esquema)) {
    const orden = cols.includes("id") ? "id" : cols[0];
    const filas = [];
    for (let desde = 0; ; desde += PAGINA) {
      const q = await fetch(`${url}/rest/v1/${encodeURIComponent(tabla)}?select=*&order=${orden}.asc`, {
        headers: { ...h, Range: `${desde}-${desde + PAGINA - 1}`, "Range-Unit": "items" },
      });
      if (!q.ok) { manifiesto.errores.push(`tabla ${tabla}: HTTP ${q.status}`); break; }
      const lote = await q.json();
      filas.push(...lote);
      if (lote.length < PAGINA) break;
    }
    manifiesto.tablas[tabla] = { filas: filas.length, ...guardar(`tablas/${tabla}.json`, Buffer.from(JSON.stringify(filas, null, 2))) };
    console.log(`  tabla ${tabla}: ${filas.length} filas`);
  }

  async function listar(bucket, prefijo, prof = 0) {
    if (prof > 6) { manifiesto.errores.push(`storage ${bucket}/${prefijo}: profundidad máxima`); return []; }
    const res = [];
    for (let offset = 0; ; offset += 1000) {
      const q = await fetch(`${url}/storage/v1/object/list/${bucket}`, {
        method: "POST", headers: { ...h, "Content-Type": "application/json" },
        body: JSON.stringify({ prefix: prefijo, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
      });
      if (!q.ok) { manifiesto.errores.push(`storage list ${bucket}/${prefijo}: HTTP ${q.status}`); return res; }
      const lote = await q.json();
      for (const o of lote) {
        const ruta = prefijo ? `${prefijo}/${o.name}` : o.name;
        if (o.id === null) res.push(...await listar(bucket, ruta, prof + 1)); else res.push(ruta);
      }
      if (lote.length < 1000) return res;
    }
  }
  if (!buckets) {
    const qb = await fetch(`${url}/storage/v1/bucket`, { headers: h });
    if (!qb.ok) { console.error(`[error] lista de buckets HTTP ${qb.status}`); return 1; }
    buckets = (await qb.json()).map((x) => x.id).sort();
  }
  manifiesto.buckets = buckets;
  for (const bucket of buckets) {
    const rutas = await listar(bucket, "");
    manifiesto.storage[bucket] = { objetos: rutas.length, archivos: {} };
    for (const ruta of rutas) {
      if (ruta.split("/").some((s) => s === ".." || s === "")) { manifiesto.errores.push(`ruta rechazada en ${bucket}`); continue; }
      const q = await fetch(`${url}/storage/v1/object/${bucket}/${ruta.split("/").map(encodeURIComponent).join("/")}`, { headers: h });
      if (!q.ok) { manifiesto.errores.push(`storage get ${bucket}: HTTP ${q.status}`); continue; }
      manifiesto.storage[bucket].archivos[ruta] = guardar(join("storage", bucket, ...ruta.split("/")), Buffer.from(await q.arrayBuffer()));
    }
    console.log(`  bucket ${bucket}: ${rutas.length} objetos`);
  }

  guardar("MANIFIESTO.json", Buffer.from(JSON.stringify(manifiesto, null, 2)));
  const total = readdirSync(join(base, "tablas")).length;
  console.log(`[ok] ${total} tablas y ${Object.values(manifiesto.storage).reduce((a, b) => a + b.objetos, 0)} objetos en ${base}`);
  if (manifiesto.errores.length) { console.error(`[AVISO] ${manifiesto.errores.length} error(es): ver MANIFIESTO.json → errores. Respaldo INCOMPLETO.`); return 1; }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(2); });
}
