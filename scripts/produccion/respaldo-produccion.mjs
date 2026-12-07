// Respaldo LÓGICO de PRODUCCIÓN por la API: 100 % SOLO LECTURA (GET de tablas, list/download de TODOS los buckets).
// Mismo núcleo que scripts/staging/respaldo-staging.mjs. Paso 1 del despliegue (docs/google-play/PUBLICACION-GOOGLE-PLAY.md §6).
//
//   node --env-file=<repo principal>/.env.local scripts/produccion/respaldo-produccion.mjs --plan
//   node --use-system-ca --env-file=<repo principal>/.env.local scripts/produccion/respaldo-produccion.mjs \
//        --destino=C:\Users\Martin\Documents\respaldos-tila --confirmar=imbtepvdscdtpxkleihi.supabase.co
//
// Lee NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY. Se niega si la URL no es la de producción, si --confirmar no
// coincide exactamente o si el destino está dentro del repositorio (son datos personales reales: nunca a git).
// No imprime claves ni contenido de filas: solo nombres de tablas/buckets y conteos.
// Complemento obligatorio: docs/staging/LEER-ESQUEMA-PRODUCCION.sql (funciones, policies, grants), que corre el usuario.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsearArgs, validarDestino, ejecutarRespaldo } from "../staging/respaldo-staging.mjs";

export const HOST_PRODUCCION = "imbtepvdscdtpxkleihi.supabase.co";

export function validarOrigenProduccion(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { return "NEXT_PUBLIC_SUPABASE_URL inválida o ausente"; }
  if (u.protocol !== "https:" || u.hostname.toLowerCase() !== HOST_PRODUCCION) return `la URL no es la de producción (${u.hostname})`;
  return null;
}

async function main() {
  const args = parsearArgs(process.argv.slice(2));
  if (args.errores.length) { for (const e of args.errores) console.error(`[uso] ${e}`); return 3; }
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  const errUrl = validarOrigenProduccion(url);
  if (errUrl) { console.error(`[guarda] ${errUrl}. Abortado.`); return 2; }
  if (args.plan) {
    console.log(`[plan] Respaldo SOLO LECTURA de ${HOST_PRODUCCION}: todas las tablas de PostgREST, todos los buckets, manifiesto SHA-256.`);
    console.log(`[plan] Sin red en este modo. Para ejecutar: --destino=<carpeta fuera del repo> --confirmar=${HOST_PRODUCCION}`);
    return 0;
  }
  if (args.confirmar !== HOST_PRODUCCION) { console.error("[guarda] --confirmar no coincide con el host de producción. Abortado."); return 2; }
  const err = validarDestino(args.destino);
  if (err) { console.error(`[guarda] ${err}. Abortado.`); return 2; }
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!clave) { console.error("[guarda] falta SUPABASE_SERVICE_ROLE_KEY"); return 2; }
  return ejecutarRespaldo({ url, clave, host: HOST_PRODUCCION, destino: args.destino, prefijo: "respaldo-produccion", buckets: null });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(2); });
}
