// Crea las DOS cuentas de revisión de Google Play por el registro NORMAL de la app (queda el consentimiento legal), aprueba
// al transportista con un admin, le sube documentación ficticia marcada "DOCUMENTO DE PRUEBA" y publica una carga de
// demostración del cliente (sin pago). Idempotente: si una cuenta ya existe, la reutiliza.
//
// ⚠ En PRODUCCIÓN solo con autorización expresa. Probar antes contra staging (--base=http://127.0.0.3:3133).
//
//   Variables (las escribe el usuario en SU consola; el script nunca las imprime):
//     REVISION_CLAVE_CLIENTE, REVISION_CLAVE_TRANSPORTISTA   contraseñas de las cuentas (≥ 12 caracteres) → Play Console
//     REVISION_ADMIN_EMAIL, REVISION_ADMIN_CLAVE             un admin real de TILA, para aprobar al transportista
//     NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY   (vienen del --env-file) para subir con el token de la app
//
//   node --use-system-ca --env-file=<.env del entorno> scripts/produccion/crear-cuentas-revision.mjs \
//        --base=https://tila-logistica.vercel.app --confirmar=tila-logistica.vercel.app
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const CUENTAS = {
  cliente: { email: "revision-cliente@tilalogistica.com", nombre: "Revisión Google Play (Cliente)" },
  transportista: { email: "revision-transportista@tilalogistica.com", nombre: "Revisión Google Play (Transportista)" },
};
export const DOCS_PERSONALES = ["dni_frente", "dni_dorso", "licencia", "antecedentes_penales"];
const BASES_PERMITIDAS = ["https://tila-logistica.vercel.app", "http://127.0.0.3:3133", "http://127.0.0.2:3132", "http://127.0.0.1:3131"];

export function validarArgs(argv, env) {
  const a = Object.fromEntries(argv.filter((x) => x.startsWith("--")).map((x) => { const [k, ...v] = x.slice(2).split("="); return [k, v.join("=")]; }));
  const errores = [];
  const base = (a.base ?? "").replace(/\/$/, "");
  if (!BASES_PERMITIDAS.includes(base)) errores.push(`--base debe ser una de: ${BASES_PERMITIDAS.join(", ")}`);
  else if (a.confirmar !== new URL(base).host) errores.push(`--confirmar debe ser exactamente ${new URL(base).host}`);
  for (const v of ["REVISION_CLAVE_CLIENTE", "REVISION_CLAVE_TRANSPORTISTA"]) {
    if ((env[v] ?? "").length < 12) errores.push(`${v} falta o tiene menos de 12 caracteres`);
  }
  if (env.REVISION_CLAVE_CLIENTE && env.REVISION_CLAVE_CLIENTE === env.REVISION_CLAVE_TRANSPORTISTA) errores.push("las dos contraseñas deben ser distintas");
  for (const v of ["REVISION_ADMIN_EMAIL", "REVISION_ADMIN_CLAVE", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]) {
    if (!env[v]) errores.push(`falta ${v}`);
  }
  return { base, errores };
}

async function imagenPrueba(texto) {
  const sharp = (await import("sharp")).default;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760">
    <rect width="100%" height="100%" fill="#f1f5f9"/><rect x="30" y="30" width="1140" height="700" fill="none" stroke="#dc2626" stroke-width="12" stroke-dasharray="40 20"/>
    <text x="600" y="300" font-family="Arial" font-size="92" font-weight="bold" fill="#dc2626" text-anchor="middle">DOCUMENTO DE PRUEBA</text>
    <text x="600" y="400" font-family="Arial" font-size="44" fill="#334155" text-anchor="middle">${texto}</text>
    <text x="600" y="480" font-family="Arial" font-size="36" fill="#334155" text-anchor="middle">Cuenta de revisión de Google Play · sin validez legal</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

async function main() {
  const { base, errores } = validarArgs(process.argv.slice(2), process.env);
  if (errores.length) { for (const e of errores) console.error(`[uso] ${e}`); return 3; }
  const env = process.env;
  const supa = env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, "");
  const esProduccion = base.startsWith("https://");
  if (esProduccion !== supa.includes("imbtepvdscdtpxkleihi")) { console.error("[guarda] la base de Supabase del --env-file no corresponde al entorno de --base. Abortado."); return 2; }

  const pedir = async (metodo, ruta, cuerpo, cookie) => {
    const r = await fetch(base + ruta, { method: metodo, headers: { ...(cuerpo ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const texto = await r.text(); let json = null; try { json = JSON.parse(texto); } catch { /* */ }
    return { status: r.status, json, cookie: r.headers.getSetCookie?.().find((c) => c.startsWith("tila_sesion="))?.split(";")[0] ?? null };
  };
  const login = async (email, password) => {
    const r = await pedir("POST", "/api/auth/login", { email, password });
    if (r.status !== 200 || !r.cookie) throw new Error(`login ${email} → HTTP ${r.status} ${r.json?.error ?? ""}`);
    return { id: r.json.usuario.id, cookie: r.cookie };
  };
  const paso = (t) => console.log(`· ${t}`);

  // 1. Cliente
  const rc = await pedir("POST", "/api/usuarios/registro-cliente", { nombre: CUENTAS.cliente.nombre, email: CUENTAS.cliente.email, password: env.REVISION_CLAVE_CLIENTE, telefono: "+54 9 11 0000-0000", acepta_terminos: true });
  if (![201, 409].includes(rc.status)) throw new Error(`registro cliente → HTTP ${rc.status} ${rc.json?.error ?? ""}`);
  paso(`cliente ${rc.status === 201 ? "creado" : "ya existía"}`);

  // 2. Transportista (valores ficticios con formato válido; nada real)
  const rt = await pedir("POST", "/api/usuarios/registro-chofer-usuario", {
    nombre: CUENTAS.transportista.nombre, email: CUENTAS.transportista.email, password: env.REVISION_CLAVE_TRANSPORTISTA,
    telefono: "+54 9 11 0000-0001", dni: "99000001", cuit_cuil: "20-99000001-0", licencia: "PRUEBA", cnrt_ruta: "PRUEBA",
    patente: "AA000AA", tipo_vehiculo: "Utilitario", tipo_carroceria: "Furgón cerrado", categoria_legal: "N1", zona_operativa: "CABA",
    capacidad_carga: "1 t", seguro_carga: "PRUEBA", metodo_cobro: "transferencia", alias_cbu_cvu: "revision.google.play",
    titular_cuenta: "Revisión Google Play", banco_billetera: "Banco de prueba", acepta_terminos: true, acepta_contrato: true });
  if (![200, 201, 409].includes(rt.status)) throw new Error(`registro transportista → HTTP ${rt.status} ${rt.json?.error ?? ""}`);
  paso(`transportista ${rt.status === 409 ? "ya existía" : "creado"}`);

  // 3. Aprobación por un admin real (misma ruta que el panel)
  const adm = await login(env.REVISION_ADMIN_EMAIL, env.REVISION_ADMIN_CLAVE);
  const lista = await pedir("GET", "/api/admin/usuarios?rol=chofer", null, adm.cookie);
  const filas = Array.isArray(lista.json) ? lista.json : lista.json?.usuarios ?? lista.json?.data ?? [];
  const chofer = filas.find((u) => String(u.email).toLowerCase() === CUENTAS.transportista.email);
  if (!chofer) throw new Error(`no encontré al transportista en /api/admin/usuarios (HTTP ${lista.status}): aprobarlo desde el panel admin y volver a correr`);
  if (chofer.estado_aprobacion !== "aprobado") {
    const ap = await pedir("PATCH", `/api/admin/usuarios/${chofer.id}/estado`, { accion: "aprobar" }, adm.cookie);
    if (ap.status !== 200) throw new Error(`aprobar transportista → HTTP ${ap.status} ${ap.json?.error ?? ""}`);
  }
  paso("transportista aprobado");

  // 4. Documentación ficticia, subida con el token de la app (bucket privado)
  const tr = await login(CUENTAS.transportista.email, env.REVISION_CLAVE_TRANSPORTISTA);
  for (const tipo of DOCS_PERSONALES) {
    const t = await pedir("POST", "/api/chofer/archivos/subida", { tipo, bucket: "documentacion-choferes", ext: "jpg" }, tr.cookie);
    if (t.status !== 200 || !t.json?.token) throw new Error(`token de subida ${tipo} → HTTP ${t.status}`);
    const up = await fetch(`${supa}/storage/v1/object/upload/sign/documentacion-choferes/${t.json.ruta}?token=${encodeURIComponent(t.json.token)}`, {
      method: "PUT", headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, Authorization: `Bearer ${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`, "Content-Type": "image/jpeg" },
      body: await imagenPrueba(tipo.replace(/_/g, " ").toUpperCase()) });
    if (!up.ok) throw new Error(`subida ${tipo} → HTTP ${up.status}`);
    const reg = await pedir("POST", "/api/chofer/documentacion", { tipo, url: t.json.referencia }, tr.cookie);
    if (reg.status !== 200) throw new Error(`registrar ${tipo} → HTTP ${reg.status}`);
  }
  paso(`documentación ficticia cargada (${DOCS_PERSONALES.length} archivos)`);

  // 5. Carga de demostración del cliente (queda pendiente de pago: el revisor no paga)
  const cl = await login(CUENTAS.cliente.email, env.REVISION_CLAVE_CLIENTE);
  const cuerpo = (km) => ({ origen: "Obelisco, Buenos Aires", destino: "La Plata, Buenos Aires", tipo_vehiculo: "Utilitario", tipo_carroceria: "Furgón cerrado",
    categoria_legal: "N1", peso: "200 kg", tipo_carga: "Carga común", detalles: "Carga de demostración para la revisión de Google Play", km_estimados: km, paradas_intermedias: [] });
  let pub = await pedir("POST", "/api/cargas/publicar", cuerpo(60), cl.cookie);
  if (pub.status === 409 && pub.json?.codigo === "KM_DESACTUALIZADOS") pub = await pedir("POST", "/api/cargas/publicar", cuerpo(pub.json.km_estimados), cl.cookie);
  if (![200, 201].includes(pub.status)) throw new Error(`publicar carga de demostración → HTTP ${pub.status} ${pub.json?.error ?? ""}`);
  paso(`carga de demostración publicada (id ${pub.json?.carga?.id ?? "?"})`);
  console.log("[ok] Cuentas de revisión listas. Cargar emails y contraseñas en Play Console → Contenido de la app → Acceso a la app.");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(`[error] ${String(e?.message ?? e)}`); process.exit(1); });
}
