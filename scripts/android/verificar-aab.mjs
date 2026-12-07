// Verifica un AAB de TILA ANTES de subirlo a Google Play (solo lectura; no necesita red ni credenciales):
//   · la app carga PRODUCCIÓN (server.url = https://tila-logistica.vercel.app, sin cleartext): un build de prueba apuntado a
//     staging o a localhost nunca debe llegar a la tienda;
//   · sin permisos amplios de fotos/almacenamiento (READ_MEDIA_IMAGES, READ_EXTERNAL_STORAGE) ni ubicación en segundo plano;
//   · applicationId, y si está firmado (con --exigir-firma falla si no lo está).
//   node scripts/android/verificar-aab.mjs <ruta.aab> [--exigir-firma]
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const URL_PRODUCCION = "https://tila-logistica.vercel.app";
const PERMISOS_PROHIBIDOS = ["android.permission.READ_MEDIA_IMAGES", "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.READ_MEDIA_VIDEO", "android.permission.ACCESS_BACKGROUND_LOCATION", "android.permission.MANAGE_EXTERNAL_STORAGE"];

/** Lee las entradas de un ZIP (formato del AAB) sin dependencias. */
export function leerZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("no es un ZIP/AAB válido");
  const total = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  const entradas = new Map();
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("directorio central corrupto");
    const metodo = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20);
    const ln = buf.readUInt16LE(p + 28), lx = buf.readUInt16LE(p + 30), lc = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString("utf8", p + 46, p + 46 + ln);
    entradas.set(nombre, () => {
      const inicio = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const datos = buf.subarray(inicio, inicio + comp);
      return metodo === 0 ? datos : inflateRawSync(datos);
    });
    p += 46 + ln + lx + lc;
  }
  return entradas;
}

export function verificarAab(buf, { exigirFirma = false } = {}) {
  const e = leerZip(buf); const fallas = []; const info = {};
  const cfg = e.get("base/assets/capacitor.config.json");
  if (!cfg) fallas.push("falta base/assets/capacitor.config.json (¿se corrió `npx cap sync android`?)");
  else {
    const c = JSON.parse(cfg().toString("utf8"));
    info.serverUrl = c.server?.url; info.appId = c.appId;
    if (c.server?.url !== URL_PRODUCCION) fallas.push(`server.url = ${c.server?.url} (debe ser ${URL_PRODUCCION})`);
    if (c.server?.cleartext) fallas.push("server.cleartext = true (debe ser false)");
  }
  const man = e.get("base/manifest/AndroidManifest.xml");
  if (!man) fallas.push("falta base/manifest/AndroidManifest.xml");
  else {
    const t = man().toString("latin1");
    for (const p of PERMISOS_PROHIBIDOS) if (t.includes(p)) fallas.push(`permiso no permitido para TILA: ${p}`);
    info.permisos = [...new Set(t.match(/android\.permission\.[A-Z_]+/g) ?? [])].sort();
    if (!t.includes("com.tilalogistica.app")) fallas.push("el manifiesto no declara com.tilalogistica.app");
  }
  info.firmado = [...e.keys()].some((n) => /^META-INF\/.+\.(RSA|EC|DSA)$/i.test(n));
  if (exigirFirma && !info.firmado) fallas.push("el AAB no está firmado con la clave de subida");
  return { fallas, info };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("verificar-aab.mjs")) {
  const ruta = process.argv[2];
  if (!ruta) { console.error("uso: node scripts/android/verificar-aab.mjs <ruta.aab> [--exigir-firma]"); process.exit(3); }
  const { fallas, info } = verificarAab(readFileSync(ruta), { exigirFirma: process.argv.includes("--exigir-firma") });
  console.log(`appId: ${info.appId} · server.url: ${info.serverUrl} · firmado: ${info.firmado ? "sí" : "no"}`);
  // Incluye permisos que protegen componentes de librerías (p. ej. DUMP del ProfileInstallReceiver de AndroidX), no solo uses-permission.
  console.log(`permisos mencionados en el manifiesto: ${(info.permisos ?? []).join(", ")}`);
  if (fallas.length) { for (const f of fallas) console.error(`✗ ${f}`); process.exit(1); }
  console.log("✓ AAB apto para subir a Google Play");
}
