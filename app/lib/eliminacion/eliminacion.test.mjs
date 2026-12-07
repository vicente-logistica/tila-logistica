import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import {
  sumarDiasHabiles, fechaLimite, fechaArgentina, plazoVencido, accionPermitida, columnasSinClasificar,
  COLUMNAS_USUARIOS_CONSERVAR, COLUMNAS_USUARIOS_ANONIMIZAR, describirBloqueos, emailAnonimizado, normalizarEmail,
  numeroSolicitud, textoAcotado,
} from "./reglas.ts";
import { verificarPassword, claveIntento } from "./credenciales.ts";
import { borrarArchivos, normalizarPendientes } from "./archivos.ts";
import {
  solicitarDesdeApp, solicitarDesdeWeb, cancelarPropia, estadoPropio, listarAdmin, registrarManual, accionAdmin,
  procesarVencimientos,
} from "./servidor.ts";

const SECRETO = "s".repeat(40);
const BASE = "https://proyecto.supabase.co";
const ID_CLIENTE = "11111111-1111-4111-8111-111111111111";
const ID_CHOFER = "22222222-2222-4222-8222-222222222222";
const ID_ADMIN = "33333333-3333-4333-8333-333333333333";
const ID_ADMIN2 = "44444444-4444-4444-8444-444444444444";

/** Captura console.error/log para verificar que no se filtran datos personales. */
async function capturarLogs(fn) {
  const lineas = [];
  const e = console.error, l = console.log, w = console.warn;
  console.error = (...a) => lineas.push(a.join(" "));
  console.log = (...a) => lineas.push(a.join(" "));
  console.warn = (...a) => lineas.push(a.join(" "));
  try { const r = await fn(); return { r, lineas }; } finally { console.error = e; console.log = l; console.warn = w; }
}

// ═══════════════ Doble de Supabase en memoria (PostgREST mínimo) ═══════════════

function crearDb({ tablas = {}, rpc = {} } = {}) {
  const datos = {
    usuarios: [], solicitudes_eliminacion_cuenta: [], intentos_eliminacion_web: [],
    configuracion_eliminacion: [{ id: 1, plazo_dias_habiles: 5, feriados: [], web_max_fallidos_cuenta: 3, web_max_fallidos_origen: 5, web_ventana_minutos: 60 }],
    politica_retencion_datos: [{ categoria: "chat_mensajes", accion: "conservar_plazo", plazo_meses: 12, estado_validacion: "pendiente_validacion_juridica" }],
    ...structuredClone(tablas),
  };
  let secuencia = 100;
  const llamadasRpc = [];
  const ABIERTOS = ["pendiente_verificacion", "confirmada"];

  function consulta(tabla) {
    const filtros = [];
    let op = "select", payload = null, opciones = {}, orden = null, limite = null, modo = "lista", devolver = false, columnas = "*";
    const b = {
      select(c, o) { if (op === "select") { opciones = o ?? {}; columnas = c ?? "*"; } else devolver = true; return b; },
      insert(p) { op = "insert"; payload = Array.isArray(p) ? p : [p]; return b; },
      update(p) { op = "update"; payload = p; return b; },
      delete() { op = "delete"; return b; },
      eq(c, v) { filtros.push((f) => f[c] === v); return b; },
      neq(c, v) { filtros.push((f) => JSON.stringify(f[c]) !== (typeof v === "string" ? v : JSON.stringify(v))); return b; },
      in(c, vs) { filtros.push((f) => vs.includes(f[c])); return b; },
      gte(c, v) { filtros.push((f) => String(f[c]) >= String(v)); return b; },
      order(c, o) { orden = { c, asc: o?.ascending !== false }; return b; },
      limit(n) { limite = n; return b; },
      maybeSingle() { modo = "maybe"; return b; },
      single() { modo = "single"; return b; },
      then(res, rej) { return Promise.resolve(ejecutar()).then(res, rej); },
    };
    function ejecutar() {
      if (!(tabla in datos)) return { data: null, error: { code: "42P01", message: `relation "${tabla}" does not exist` } };
      const filas = datos[tabla];
      const coincide = (f) => filtros.every((fn) => fn(f));
      if (op === "insert") {
        for (const p of payload) {
          if (tabla === "solicitudes_eliminacion_cuenta" && ABIERTOS.includes(p.estado)
              && filas.some((f) => f.usuario_id === p.usuario_id && ABIERTOS.includes(f.estado))) {
            return { data: null, error: { code: "23505", message: "duplicate key ux_eliminacion_abierta_por_usuario" } };
          }
        }
        const nuevas = payload.map((p) => ({ id: ++secuencia, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          bloqueos: [], excepciones: [], archivos_pendientes: [], reclamo_abierto: false, conciliacion_confirmada: false, ...p }));
        filas.push(...nuevas);
        return { data: modo === "lista" ? nuevas : nuevas[0], error: null };
      }
      if (op === "update") {
        const afectadas = filas.filter(coincide);
        for (const f of afectadas) Object.assign(f, structuredClone(payload));
        return { data: devolver ? structuredClone(afectadas) : null, error: null };
      }
      if (op === "delete") {
        const quedan = filas.filter((f) => !coincide(f));
        datos[tabla] = quedan;
        return { data: null, error: null };
      }
      let r = filas.filter(coincide);
      if (orden) r = [...r].sort((a, z) => (String(a[orden.c]) < String(z[orden.c]) ? -1 : 1) * (orden.asc ? 1 : -1));
      if (limite !== null) r = r.slice(0, limite);
      if (opciones.head) return { data: null, count: r.length, error: null };
      if (columnas !== "*") { const cs = columnas.split(",").map((x) => x.trim()); r = r.map((f) => Object.fromEntries(cs.map((k) => [k, f[k]]))); }
      if (modo === "maybe") return { data: r[0] ? structuredClone(r[0]) : null, error: null };
      if (modo === "single") return r[0] ? { data: structuredClone(r[0]), error: null } : { data: null, error: { code: "PGRST116" } };
      return { data: structuredClone(r), error: null };
    }
    return b;
  }

  return {
    datos, llamadasRpc,
    from: (t) => consulta(t),
    async rpc(fn, args) {
      llamadasRpc.push({ fn, args });
      if (rpc[fn]) return rpc[fn](args, datos);
      return { data: null, error: { code: "PGRST202", message: `Could not find the function ${fn}` } };
    },
  };
}

const hashDe = (p) => bcrypt.hashSync(p, 4);
const usuariosBase = () => [
  { id: ID_CLIENTE, rol: "cliente", email: "cliente@ejemplo.com", password: hashDe("clave-cliente"), eliminado: false, anonimizado_at: null, estado_aprobacion: "aprobado", nombre: "Ana Cliente" },
  { id: ID_CHOFER, rol: "chofer", email: "chofer@ejemplo.com", password: "legacy-plano", eliminado: false, anonimizado_at: null, estado_aprobacion: "aprobado", nombre: "Beto Chofer" },
  { id: ID_ADMIN, rol: "admin", email: "admin@ejemplo.com", password: hashDe("clave-admin"), eliminado: false, anonimizado_at: null, estado_aprobacion: "aprobado", nombre: "Admin" },
  { id: ID_ADMIN2, rol: "admin", email: "admin2@ejemplo.com", password: hashDe("x"), eliminado: false, anonimizado_at: null, estado_aprobacion: "aprobado", nombre: "Admin 2" },
];
const rpcSinBloqueos = { eliminacion_evaluar_bloqueos: () => ({ data: [], error: null }) };

// ═══════════════ Reglas ═══════════════

test("días hábiles: 5 desde un lunes = lunes siguiente; saltea fines de semana y feriados", () => {
  assert.equal(sumarDiasHabiles("2026-12-07", 5), "2026-12-14");            // lun → lun
  assert.equal(sumarDiasHabiles("2026-12-04", 5), "2026-12-11");            // vie → vie
  assert.equal(sumarDiasHabiles("2026-12-05", 1), "2026-12-07");            // sáb → lun
  assert.equal(sumarDiasHabiles("2026-12-07", 5, ["2026-12-08"]), "2026-12-15"); // feriado 8/12
  assert.equal(sumarDiasHabiles("2026-12-07", 0), "2026-12-07");
  assert.throws(() => sumarDiasHabiles("07/12/2026", 5));
});

test("fecha límite usa la fecha de Argentina (UTC−3): una solicitud a las 23:30 del viernes cuenta desde el viernes", () => {
  const viernes2330AR = new Date("2026-12-05T02:30:00Z"); // = vie 04/12 23:30 en Argentina
  assert.equal(fechaArgentina(viernes2330AR), "2026-12-04");
  assert.equal(fechaLimite(viernes2330AR, 5), "2026-12-11");
  assert.equal(plazoVencido("2026-12-11", new Date("2026-12-12T12:00:00Z")), true);
  assert.equal(plazoVencido("2026-12-11", new Date("2026-12-11T12:00:00Z")), false);
  assert.equal(plazoVencido(null, new Date()), false);
});

test("transiciones: solo se ejecuta una solicitud confirmada; cancelar/rechazar solo abiertas", () => {
  assert.equal(accionPermitida("ejecutar", "confirmada"), true);
  for (const e of ["pendiente_verificacion", "cancelada", "rechazada", "ejecutada"]) assert.equal(accionPermitida("ejecutar", e), false, e);
  assert.equal(accionPermitida("cancelar", "ejecutada"), false);
  assert.equal(accionPermitida("verificar", "confirmada"), false);
  assert.equal(accionPermitida("rechazar", "pendiente_verificacion"), true);
});

test("clasificación de columnas de usuarios: las 42 del esquema de producción (2026-10-11) + anonimizado_at están clasificadas, sin solapamiento", () => {
  const PRODUCCION = ["id", "nombre", "email", "password", "telefono", "rol", "acepta_terminos", "created_at", "cuit", "contacto",
    "direccion", "deposito", "dni", "cuit_cuil", "licencia", "cnrt_ruta", "antecedentes", "patente", "vehiculo", "capacidad_carga",
    "seguro_vehiculo", "seguro_carga", "vtv_rto", "metodo_cobro", "alias_cbu_cvu", "titular_cuenta", "banco_billetera",
    "estado_validacion", "online", "zona_operativa", "estado_aprobacion", "eliminado", "bateria_nivel", "bateria_cargando",
    "ultima_senal_at", "categoria_legal", "tipo_vehiculo", "tipo_carroceria", "navegador_preferido", "vehiculo_activo_id",
    "fecha_aceptacion_terminos", "estado_doc"];
  assert.equal(PRODUCCION.length, 42);
  assert.deepEqual(columnasSinClasificar([...PRODUCCION, "anonimizado_at"]), []);
  assert.deepEqual(columnasSinClasificar(["columna_nueva"]), ["columna_nueva"]);
  const solapadas = COLUMNAS_USUARIOS_CONSERVAR.filter((c) => COLUMNAS_USUARIOS_ANONIMIZAR.includes(c));
  assert.deepEqual(solapadas, []);
  // Toda columna con datos personales identificatorios se anonimiza.
  for (const c of ["nombre", "email", "password", "telefono", "dni", "cuit_cuil", "alias_cbu_cvu", "antecedentes", "licencia", "direccion"]) {
    assert.ok(COLUMNAS_USUARIOS_ANONIMIZAR.includes(c), c);
  }
});

test("utilidades: email anonimizado único y en dominio reservado; número legible; textos acotados", () => {
  assert.equal(emailAnonimizado(ID_CLIENTE), `baja-${ID_CLIENTE}@eliminado.invalid`);
  assert.equal(numeroSolicitud(42), "BAJA-000042");
  assert.equal(normalizarEmail("  Ana@Ejemplo.COM "), "ana@ejemplo.com");
  assert.equal(normalizarEmail("sin-arroba"), null);
  assert.equal(textoAcotado("  a   b  ", 10), "a b");
  assert.equal(textoAcotado("   ", 10), null);
  assert.deepEqual(describirBloqueos([{ codigo: "viaje_activo_cliente", cantidad: 2 }, { codigo: "x" }, null]).map((b) => b.codigo), ["viaje_activo_cliente", "x"]);
});

// ═══════════════ Credenciales ═══════════════

test("contraseña: bcrypt y texto plano legacy; vacía, nula o anonimizada nunca coincide", async () => {
  assert.equal(await verificarPassword(hashDe("abc"), "abc"), true);
  assert.equal(await verificarPassword(hashDe("abc"), "abd"), false);
  assert.equal(await verificarPassword("plano", "plano"), true);
  assert.equal(await verificarPassword("plano", "plano2"), false);
  assert.equal(await verificarPassword(null, "x"), false);           // cuenta anonimizada (password NULL)
  assert.equal(await verificarPassword("", ""), false);
  assert.equal(await verificarPassword(hashDe("abc"), "x".repeat(201)), false);
});

test("claves HMAC de intentos: 64 hex, separadas por tipo, no contienen el valor", () => {
  const k = claveIntento(SECRETO, "cuenta", "ana@ejemplo.com");
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.notEqual(k, claveIntento(SECRETO, "origen", "ana@ejemplo.com"));
  assert.notEqual(k, claveIntento("otro".repeat(10), "cuenta", "ana@ejemplo.com"));
  assert.ok(!k.includes("ana"));
});

// ═══════════════ Borrado de archivos ═══════════════

function crearAlmacen(inicial, { fallarEn = [], listadoFalla = false } = {}) {
  const objetos = { "documentacion-choferes": new Set(), vehiculos: new Set() };
  for (const [b, r] of inicial) objetos[b].add(r);
  const eliminados = [];
  return {
    objetos, eliminados,
    async eliminar(bucket, rutas) {
      for (const r of rutas) if (!fallarEn.includes(r)) { objetos[bucket].delete(r); eliminados.push(`${bucket}/${r}`); }
      return { error: null };
    },
    async listar(bucket, carpeta) {
      if (listadoFalla) return null;
      const pref = carpeta ? `${carpeta}/` : "";
      const vistos = new Map();
      for (const r of objetos[bucket]) {
        if (!r.startsWith(pref)) continue;
        const resto = r.slice(pref.length);
        const i = resto.indexOf("/");
        if (i < 0) vistos.set(resto, { name: resto, id: "obj" });
        else vistos.set(resto.slice(0, i), { name: resto.slice(0, i), id: null });
      }
      return [...vistos.values()];
    },
  };
}
const url = (b, r) => `${BASE}/storage/v1/object/public/${b}/${r}`;

test("archivos: borra referencias + barre la carpeta del usuario (huérfanos) y VERIFICA que ya no estén", async () => {
  const alm = crearAlmacen([
    ["documentacion-choferes", `${ID_CHOFER}/dni_frente.jpg`],
    ["documentacion-choferes", `${ID_CHOFER}/viejo/licencia.pdf`],   // huérfano en subcarpeta
    ["vehiculos", `${ID_CHOFER}/foto_frente.jpg`],
    ["documentacion-choferes", `evidencias/55/carga_1.jpg`],          // evidencia: NO se toca
    ["documentacion-choferes", `${ID_CLIENTE}/dni.jpg`],              // de otro usuario: NO se toca
  ]);
  const r = await borrarArchivos(alm, BASE, [url("documentacion-choferes", `${ID_CHOFER}/dni_frente.jpg`), "https://otro.host/x.jpg", null], ID_CHOFER);
  assert.equal(r.borrados, 3);
  assert.deepEqual(r.pendientes, []);
  assert.deepEqual(r.no_reconocidas, ["https://otro.host/x.jpg"]);
  assert.ok(alm.objetos["documentacion-choferes"].has("evidencias/55/carga_1.jpg"));
  assert.ok(alm.objetos["documentacion-choferes"].has(`${ID_CLIENTE}/dni.jpg`));
  assert.equal([...alm.objetos.vehiculos].length, 0);
});

test("archivos: si el borrado no se puede verificar, queda PENDIENTE (nunca se da por borrado)", async () => {
  const ruta = `${ID_CHOFER}/seguro.pdf`;
  const alm = crearAlmacen([["documentacion-choferes", ruta]], { fallarEn: [ruta] });
  const r = await borrarArchivos(alm, BASE, [url("documentacion-choferes", ruta)], null);
  assert.equal(r.borrados, 0);
  assert.deepEqual(r.pendientes, [url("documentacion-choferes", ruta)]);

  const alm2 = crearAlmacen([["vehiculos", `${ID_CHOFER}/a.jpg`]], { listadoFalla: true });
  const r2 = await borrarArchivos(alm2, BASE, [], ID_CHOFER);
  assert.equal(r2.borrados, 0);
  assert.ok(r2.pendientes.some((p) => p.startsWith("storage://")));
});

test("archivos: referencias con ../ o de buckets ajenos no se procesan como propias", async () => {
  const alm = crearAlmacen([["documentacion-choferes", `${ID_CLIENTE}/dni.jpg`]]);
  const r = await borrarArchivos(alm, BASE, [url("documentacion-choferes", `${ID_CHOFER}/../${ID_CLIENTE}/dni.jpg`), url("otro-bucket", "x.jpg")], null);
  assert.equal(r.borrados, 0);
  assert.equal(r.no_reconocidas.length, 2);
  assert.ok(alm.objetos["documentacion-choferes"].has(`${ID_CLIENTE}/dni.jpg`));
  assert.deepEqual(normalizarPendientes([`storage://vehiculos/${ID_CHOFER}/`, "storage://vehiculos/a/b.jpg", "storage://x/y"], BASE),
    { referencias: [url("vehiculos", "a/b.jpg")], carpetas: [{ bucket: "vehiculos", usuario: ID_CHOFER }] });
});

// ═══════════════ Canal app ═══════════════

test("app: exige confirmación expresa, contraseña correcta; crea solicitud CONFIRMADA con plazo de 5 días hábiles", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  assert.equal((await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente" }, SECRETO)).status, 400);
  const mal = await solicitarDesdeApp(db, ID_CLIENTE, { password: "otra", confirmo: true }, SECRETO);
  assert.equal(mal.status, 401);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta.length, 0);
  const r = await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO);
  assert.equal(r.status, 201);
  assert.equal(r.body.solicitud.estado, "confirmada");
  assert.match(r.body.solicitud.fecha_limite, /^\d{4}-\d{2}-\d{2}$/);
  const s = db.datos.solicitudes_eliminacion_cuenta[0];
  assert.equal(s.canal, "app");
  assert.equal(s.verificacion, "sesion_y_password");
  assert.ok(s.confirmada_at);
  assert.deepEqual(db.llamadasRpc.map((c) => c.fn), ["eliminacion_evaluar_bloqueos"]);
  // Nunca rehashea ni toca la cuenta.
  assert.equal(db.datos.usuarios.find((u) => u.id === ID_CHOFER).password, "legacy-plano");
});

test("app: idempotente — un reintento devuelve la misma solicitud; la carrera (23505) también", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  const a = await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  const b = await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.body.ya_existia, true);
  assert.equal(b.body.solicitud.numero, a.body.solicitud.numero);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta.length, 1);
});

test("app: límite de contraseñas fallidas por usuario (429) y sin secreto de sesión no atiende", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  for (let i = 0; i < 3; i++) assert.equal((await solicitarDesdeApp(db, ID_CLIENTE, { password: "mal", confirmo: true }, SECRETO)).status, 401);
  assert.equal((await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO)).status, 429);
  assert.equal((await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, undefined)).status, 503);
});

test("app: un admin no usa este circuito; una cuenta ya anonimizada no puede pedir nada", async () => {
  const us = usuariosBase();
  us[1].anonimizado_at = "2026-12-01T00:00:00Z";
  const db = crearDb({ tablas: { usuarios: us }, rpc: rpcSinBloqueos });
  assert.equal((await solicitarDesdeApp(db, ID_ADMIN, { password: "clave-admin", confirmo: true }, SECRETO)).status, 403);
  assert.equal((await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO)).status, 401);
  assert.equal((await solicitarDesdeApp(db, "no-es-uuid", { password: "x", confirmo: true }, SECRETO)).status, 401);
  // E-8: la cookie vieja de una cuenta anonimizada no lee ni cancela nada.
  assert.equal((await estadoPropio(db, ID_CHOFER)).status, 401);
  assert.equal((await cancelarPropia(db, ID_CHOFER)).status, 401);
  assert.equal((await estadoPropio(db, "00000000-0000-4000-8000-0000000000ff")).status, 401);
});

test("app: cancelar solo una abierta; estado propio; sin tablas → no disponible (sin romper)", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  assert.equal((await cancelarPropia(db, ID_CLIENTE)).status, 409);
  await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO);
  const c = await cancelarPropia(db, ID_CLIENTE);
  assert.equal(c.status, 200);
  assert.equal(c.body.solicitud.estado, "cancelada");
  assert.equal((await estadoPropio(db, ID_CLIENTE)).body.solicitud.estado, "cancelada");
  // Después de cancelar se puede volver a pedir.
  assert.equal((await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO)).status, 201);

  const sinTablas = crearDb({ tablas: { usuarios: usuariosBase() } });
  delete sinTablas.datos.solicitudes_eliminacion_cuenta;
  delete sinTablas.datos.configuracion_eliminacion;
  assert.deepEqual((await estadoPropio(sinTablas, ID_CLIENTE)).body, { ok: true, disponible: false, solicitud: null });
  assert.equal((await solicitarDesdeApp(sinTablas, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO)).status, 503);
});

// ═══════════════ Canal web ═══════════════

test("web: respuesta IDÉNTICA para email inexistente y contraseña incorrecta (no revela cuentas)", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  const a = await solicitarDesdeWeb(db, { email: "nadie@ejemplo.com", password: "x", confirmo: true }, "1.2.3.4", SECRETO);
  const b = await solicitarDesdeWeb(db, { email: "cliente@ejemplo.com", password: "x", confirmo: true }, "1.2.3.4", SECRETO);
  assert.equal(a.status, 401);
  assert.deepEqual(a, b);
});

test("web: campo trampa → sin efectos; credenciales válidas → solicitud confirmada canal web", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  const bot = await solicitarDesdeWeb(db, { email: "cliente@ejemplo.com", password: "clave-cliente", confirmo: true, sitio_web: "spam" }, "1.2.3.4", SECRETO);
  assert.equal(bot.status, 401);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta.length, 0);
  assert.equal(db.datos.intentos_eliminacion_web.length, 0);
  const r = await solicitarDesdeWeb(db, { email: " Cliente@Ejemplo.com ", password: "clave-cliente", confirmo: true }, "1.2.3.4", SECRETO);
  assert.equal(r.status, 201);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta[0].canal, "web");
  assert.equal(db.datos.solicitudes_eliminacion_cuenta[0].verificacion, "password_web");
});

test("web: límite por cuenta y por origen; los intentos se guardan SOLO como HMAC (sin email ni IP)", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  for (let i = 0; i < 3; i++) await solicitarDesdeWeb(db, { email: "cliente@ejemplo.com", password: "mal", confirmo: true }, "9.9.9.9", SECRETO);
  assert.equal((await solicitarDesdeWeb(db, { email: "cliente@ejemplo.com", password: "clave-cliente", confirmo: true }, "8.8.8.8", SECRETO)).status, 429);
  // Por origen: 5 fallidos desde la misma IP con emails distintos.
  const db2 = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  for (let i = 0; i < 5; i++) await solicitarDesdeWeb(db2, { email: `x${i}@ejemplo.com`, password: "mal", confirmo: true }, "7.7.7.7", SECRETO);
  assert.equal((await solicitarDesdeWeb(db2, { email: "cliente@ejemplo.com", password: "clave-cliente", confirmo: true }, "7.7.7.7", SECRETO)).status, 429);
  const texto = JSON.stringify(db.datos.intentos_eliminacion_web) + JSON.stringify(db2.datos.intentos_eliminacion_web);
  assert.ok(!/@|9\.9\.9\.9|7\.7\.7\.7|ejemplo/.test(texto));
  for (const i of db.datos.intentos_eliminacion_web) assert.match(i.clave_cuenta, /^[0-9a-f]{64}$/);
});

test("logs: ningún flujo escribe email, contraseña ni IP en los logs", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() } }); // sin rpc: fuerza el log de error de bloqueos
  const { lineas } = await capturarLogs(async () => {
    await solicitarDesdeWeb(db, { email: "cliente@ejemplo.com", password: "clave-cliente", confirmo: true }, "5.5.5.5", SECRETO);
    await solicitarDesdeWeb(db, { email: "chofer@ejemplo.com", password: "mal", confirmo: true }, "5.5.5.5", SECRETO);
    await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  });
  const todo = lineas.join("\n");
  assert.ok(!/@|clave-cliente|legacy-plano|5\.5\.5\.5|Ana Cliente/.test(todo), todo);
});

// ═══════════════ Panel admin ═══════════════

test("admin: sin rol admin en la base → 403; sin sesión → 401", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  assert.equal((await listarAdmin(db, ID_CLIENTE)).status, 403);
  assert.equal((await listarAdmin(db, null)).status, 401);
  assert.equal((await accionAdmin(db, ID_CHOFER, "1", { accion: "ejecutar" }, crearAlmacen([]), BASE)).status, 403);
  assert.equal((await procesarVencimientos(db, ID_CLIENTE, crearAlmacen([]), BASE)).status, 403);
});

test("admin manual: fecha de recepción obligatoria y no futura; verificada exige nota; queda confirmada desde la recepción", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  assert.equal((await registrarManual(db, ID_ADMIN, { email: "cliente@ejemplo.com" })).status, 400);
  assert.equal((await registrarManual(db, ID_ADMIN, { email: "cliente@ejemplo.com", fecha_recepcion: "2999-01-01" })).status, 400);
  assert.equal((await registrarManual(db, ID_ADMIN, { email: "cliente@ejemplo.com", fecha_recepcion: "2026-12-01", verificada: true, nota: "corta" })).status, 400);
  assert.equal((await registrarManual(db, ID_ADMIN, { email: "nadie@ejemplo.com", fecha_recepcion: "2026-12-01" })).status, 404);
  assert.equal((await registrarManual(db, ID_ADMIN, { email: "admin2@ejemplo.com", fecha_recepcion: "2026-12-01" })).status, 403);
  const r = await registrarManual(db, ID_ADMIN, { email: "cliente@ejemplo.com", fecha_recepcion: "2026-12-01", verificada: false });
  assert.equal(r.status, 201);
  assert.equal(r.body.solicitud.estado, "pendiente_verificacion");
  assert.equal(r.body.solicitud.fecha_limite, "2026-12-08"); // mar 01/12 + 5 hábiles
  const id = db.datos.solicitudes_eliminacion_cuenta[0].id;
  assert.equal((await accionAdmin(db, ID_ADMIN, String(id), { accion: "verificar", nota: "x" }, crearAlmacen([]), BASE)).status, 400);
  const v = await accionAdmin(db, ID_ADMIN, String(id), { accion: "verificar", nota: "Respondió desde el email registrado y confirmó DNI" }, crearAlmacen([]), BASE);
  assert.equal(v.status, 200);
  assert.equal(v.body.solicitud.estado, "confirmada");
  // Una segunda verificación (otro admin, carrera) no aplica.
  assert.equal((await accionAdmin(db, ID_ADMIN2, String(id), { accion: "verificar", nota: "Respondió desde el email registrado" }, crearAlmacen([]), BASE)).status, 409);
});

test("admin: ejecutar exige escribir ELIMINAR; con bloqueos responde 409 y no borra archivos", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: {
    ...rpcSinBloqueos,
    ejecutar_eliminacion_cuenta: () => ({ data: { ok: false, error: "bloqueos", bloqueos: [{ codigo: "viaje_activo_transportista", cantidad: 1 }] }, error: null }),
  } });
  await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  const id = String(db.datos.solicitudes_eliminacion_cuenta[0].id);
  const alm = crearAlmacen([["documentacion-choferes", `${ID_CHOFER}/dni.jpg`]]);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "ejecutar" }, alm, BASE)).status, 400);
  assert.equal(db.llamadasRpc.filter((c) => c.fn === "ejecutar_eliminacion_cuenta").length, 0);
  const r = await accionAdmin(db, ID_ADMIN, id, { accion: "ejecutar", confirmacion: "ELIMINAR" }, alm, BASE);
  assert.equal(r.status, 409);
  assert.equal(r.body.bloqueos[0].codigo, "viaje_activo_transportista");
  assert.equal(alm.eliminados.length, 0);
});

test("admin: ejecución OK → borra y verifica archivos, guarda pendientes; reintento idempotente completa lo que faltó", async () => {
  const rutaFallida = `${ID_CHOFER}/seguro.pdf`;
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: {
    ...rpcSinBloqueos,
    ejecutar_eliminacion_cuenta: ({ p_solicitud, p_actor }, d) => {
      const s = d.solicitudes_eliminacion_cuenta.find((x) => x.id === p_solicitud);
      if (s.estado === "ejecutada") return { data: { ok: true, ya_ejecutada: true, usuario_id: s.usuario_id, archivos: s.archivos_pendientes, resumen: s.resumen_ejecucion }, error: null };
      const archivos = [url("documentacion-choferes", `${ID_CHOFER}/dni.jpg`), url("documentacion-choferes", rutaFallida)];
      Object.assign(s, { estado: "ejecutada", ejecutada_at: new Date().toISOString(), archivos_pendientes: archivos, resumen_ejecucion: { documentos_borrados: 2, ejecutada_por: p_actor } });
      return { data: { ok: true, usuario_id: s.usuario_id, archivos, resumen: s.resumen_ejecucion }, error: null };
    },
  } });
  await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  const id = String(db.datos.solicitudes_eliminacion_cuenta[0].id);
  const alm = crearAlmacen([
    ["documentacion-choferes", `${ID_CHOFER}/dni.jpg`],
    ["documentacion-choferes", rutaFallida],
    ["vehiculos", `${ID_CHOFER}/huerfano.jpg`],
  ], { fallarEn: [rutaFallida] });
  const r = await accionAdmin(db, ID_ADMIN, id, { accion: "ejecutar", confirmacion: "ELIMINAR" }, alm, BASE);
  assert.equal(r.status, 200);
  assert.equal(r.body.resumen.archivos_borrados, 2);   // dni + huérfano
  assert.equal(r.body.resumen.archivos_pendientes, 1);
  const s = db.datos.solicitudes_eliminacion_cuenta[0];
  assert.deepEqual(s.archivos_pendientes, [url("documentacion-choferes", rutaFallida)]);

  // Se arregla el almacenamiento y se reintenta.
  const alm2 = { ...alm, eliminar: async (b, rutas) => { for (const x of rutas) alm.objetos[b].delete(x); return { error: null }; } };
  const r2 = await accionAdmin(db, ID_ADMIN, id, { accion: "reintentar_archivos" }, alm2, BASE);
  assert.equal(r2.status, 200);
  assert.deepEqual(db.datos.solicitudes_eliminacion_cuenta[0].archivos_pendientes, []);
  assert.equal(r2.body.resumen.archivos_borrados, 3);
  // Ejecutar otra vez una ejecutada no rompe (idempotente).
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "ejecutar", confirmacion: "ELIMINAR" }, alm2, BASE)).status, 200);
});

test("admin: conciliación, reclamo y excepción exigen motivo; la excepción exige fundamento; cambios concurrentes → 409", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  await solicitarDesdeApp(db, ID_CHOFER, { password: "legacy-plano", confirmo: true }, SECRETO);
  const id = String(db.datos.solicitudes_eliminacion_cuenta[0].id);
  const alm = crearAlmacen([]);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "confirmar_conciliacion", nota: "ok" }, alm, BASE)).status, 400);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "confirmar_conciliacion", nota: "Liquidaciones 1-14 pagadas, sin saldo" }, alm, BASE)).status, 200);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta[0].conciliacion_confirmada, true);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "marcar_reclamo", abierto: true }, alm, BASE)).status, 400);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "marcar_reclamo", abierto: true, motivo: "Reclamo por daño en carga #55" }, alm, BASE)).status, 200);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta[0].reclamo_abierto, true);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "registrar_excepcion", codigo: "obligacion_legal", motivo: "Requerimiento judicial vigente" }, alm, BASE)).status, 400);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "registrar_excepcion", codigo: "inventado", motivo: "Requerimiento judicial vigente", base_legal: "x" }, alm, BASE)).status, 400);
  // Otra modificación entre la lectura y la escritura → 409 (no se pisa el historial de excepciones).
  const lento = { ...db, from: (t) => {
    const q = db.from(t);
    if (t === "solicitudes_eliminacion_cuenta") {
      const upd = q.update.bind(q);
      q.update = (p) => { db.datos.solicitudes_eliminacion_cuenta[0].updated_at = "cambiado"; return upd(p); };
    }
    return q;
  } };
  assert.equal((await accionAdmin(lento, ID_ADMIN, id, { accion: "registrar_excepcion", codigo: "obligacion_legal", motivo: "Requerimiento judicial vigente", base_legal: "Oficio judicial" }, alm, BASE)).status, 409);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "registrar_excepcion", codigo: "obligacion_legal", motivo: "Requerimiento judicial vigente", base_legal: "Oficio judicial" }, alm, BASE)).status, 200);
  assert.equal(db.datos.solicitudes_eliminacion_cuenta[0].excepciones.length, 2); // conciliación + excepción
});

test("admin: rechazar exige motivo y cierra; no se puede ejecutar una rechazada", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: { ...rpcSinBloqueos, ejecutar_eliminacion_cuenta: () => { throw new Error("no debería llamarse"); } } });
  await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO);
  const id = String(db.datos.solicitudes_eliminacion_cuenta[0].id);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "rechazar" }, crearAlmacen([]), BASE)).status, 400);
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "rechazar", motivo: "Solicitud fraudulenta confirmada" }, crearAlmacen([]), BASE)).body.solicitud.estado, "rechazada");
  assert.equal((await accionAdmin(db, ID_ADMIN, id, { accion: "ejecutar", confirmacion: "ELIMINAR" }, crearAlmacen([]), BASE)).status, 409);
  assert.equal((await accionAdmin(db, ID_ADMIN, "abc", { accion: "reevaluar" }, crearAlmacen([]), BASE)).status, 400);
  assert.equal((await accionAdmin(db, ID_ADMIN, "999999", { accion: "reevaluar" }, crearAlmacen([]), BASE)).status, 404);
});

test("admin: vencimientos llaman a la purga con la fecha de Argentina y reintentan archivos pendientes", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase(), solicitudes_eliminacion_cuenta: [
    { id: 7, usuario_id: ID_CHOFER, estado: "ejecutada", archivos_pendientes: [url("documentacion-choferes", "evidencias/9/carga_1.jpg")], resumen_ejecucion: {} },
  ] }, rpc: { purgar_retenciones_vencidas: () => ({ data: { purgadas: 1, revision_manual: 0, suspendidas_por_reclamo: 0 }, error: null }) } });
  const alm = crearAlmacen([["documentacion-choferes", "evidencias/9/carga_1.jpg"]]);
  const r = await procesarVencimientos(db, ID_ADMIN, alm, BASE);
  assert.equal(r.status, 200);
  assert.equal(r.body.solicitudes_con_archivos_reintentadas, 1);
  assert.match(db.llamadasRpc[0].args.p_hoy, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(db.datos.solicitudes_eliminacion_cuenta[0].archivos_pendientes, []);
  assert.equal(alm.objetos["documentacion-choferes"].size, 0);
});

test("admin listado: datos mínimos por solicitud, política y configuración; sin tablas → disponible:false", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  await solicitarDesdeApp(db, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO);
  const r = await listarAdmin(db, ID_ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.solicitudes.length, 1);
  assert.equal(r.body.solicitudes[0].usuario.email, "cliente@ejemplo.com");
  assert.ok(!("password" in r.body.solicitudes[0].usuario));
  assert.equal(r.body.config.plazoDiasHabiles, 5);
  const sinTablas = crearDb({ tablas: { usuarios: usuariosBase() } });
  delete sinTablas.datos.solicitudes_eliminacion_cuenta;
  assert.equal((await listarAdmin(sinTablas, ID_ADMIN)).body.disponible, false);
});

test("carrera real: otro request crea la solicitud entre el chequeo y el insert (23505) → se devuelve esa, sin duplicar", async () => {
  const db = crearDb({ tablas: { usuarios: usuariosBase() }, rpc: rpcSinBloqueos });
  let primeraLectura = true;
  const conCarrera = { ...db, from: (t) => {
    const q = db.from(t);
    if (t === "solicitudes_eliminacion_cuenta") {
      const ins = q.insert.bind(q);
      q.insert = (p) => {
        if (primeraLectura) {
          primeraLectura = false;
          db.datos.solicitudes_eliminacion_cuenta.push({ id: 900, usuario_id: ID_CLIENTE, estado: "confirmada", canal: "web",
            recibida_at: new Date().toISOString(), fecha_limite: "2026-12-10", bloqueos: [], created_at: new Date().toISOString() });
        }
        return ins(p);
      };
    }
    return q;
  } };
  const r = await solicitarDesdeApp(conCarrera, ID_CLIENTE, { password: "clave-cliente", confirmo: true }, SECRETO);
  assert.equal(r.status, 200);
  assert.equal(r.body.ya_existia, true);
  assert.equal(r.body.solicitud.numero, "BAJA-000900");
  assert.equal(db.datos.solicitudes_eliminacion_cuenta.length, 1);
});
