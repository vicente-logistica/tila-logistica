// Tests LOCALES de regresion-anon.mjs. Sin red, sin base, sin claves reales, sin .env.staging: todo corre contra un
// Supabase FALSO en memoria que modela producción y cada medida C2–C5 por separado, más "sabotajes" (una medida que
// no surtió efecto) para comprobar que el script los DETECTA y, si una escritura prohibida pasa, se detiene.
// Ejecutar: node --test scripts/staging/smoke/regresion-anon.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as RG from "./regresion-anon.mjs";
import * as V3 from "./v3-anon.mjs";
import { CONSULTAS, COLUMNAS_USUARIOS_ANON, COLUMNAS_USUARIOS_CERRADAS } from "./consultas-anon-frontend.mjs";
import * as D from "../seed/datos.mjs";
import { REF_PRODUCCION } from "../guardas.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(AQUI, "regresion-anon.mjs");
const REF = "abcdefghij0123456789";
const ANON_FALSA = "sb_publishable_TEST0123456789abcdefABCDEF";
const SVC_FALSA = "sb_secret_TEST0123456789abcdefABCDEF";

// ═══════════════ Supabase FALSO ═══════════════
const SELECT_ANON = new Set(["usuarios", "vehiculos", "documentacion_chofer", "paradas_viaje", "viaje_evidencias"]);
const NEGADO = (tabla) => ({ data: null, error: { code: "42501", message: `permission denied for table ${tabla}` }, status: 401 });
const RLS = (tabla) => ({ data: null, error: { code: "42501", message: `new row violates row-level security policy for table "${tabla}"` }, status: 403 });

/** medidas: { C2, C3, C4, C5A, C5B } aplicadas en la base falsa. sabotaje: fallas simuladas. */
function crearMundo({ medidas = {}, sabotaje = {}, backupExiste = false } = {}) {
  const T = Object.fromEntries(["usuarios", "vehiculos", "documentacion_chofer", "cargas", "paradas_viaje", "viaje_evidencias",
    "mensajes_viaje", "billetera_chofer", "consentimientos_legales", "tarifas_config"].map((t) => [t, []]));
  if (backupExiste) T.backup_usuarios_20260614 = [];
  const almacen = { "documentacion-choferes": new Map(), vehiculos: new Map() }; // Storage: C2–C5 no lo tocan
  const m = { T, almacen, medidas, sabotaje, seq: 5000, bitacora: [] };
  const colsAnonUsuarios = () => COLUMNAS_USUARIOS_ANON.filter((c) => c !== sabotaje.columnaCerradaPorError);

  class Q {
    constructor(rol, tabla) { Object.assign(this, { rol, tabla, f: [], op: "select", cols: "*", ret: null, ord: null, lim: null, uno: false }); }
    select(c = "*") { if (this.op === "select") this.cols = c; else this.ret = c; return this; }
    insert(v) { this.op = "insert"; this.v = v; return this; }
    update(v) { this.op = "update"; this.v = v; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c, v) { this.f.push({ t: "eq", c, v }); return this; }
    in(c, vs) { this.f.push({ t: "in", c, vs }); return this; }
    like(c, p) { this.f.push({ t: "like", c, p }); return this; }
    order(c) { this.ord = c; return this; }
    limit(n) { this.lim = n; return this; }
    single() { this.uno = true; return this; }
    then(a, b) { return this.run().then(a, b); }
    ok(r) {
      return this.f.every((x) => (x.t === "eq" ? String(r[x.c]) === String(x.v) : x.t === "in" ? x.vs.some((v) => String(v) === String(r[x.c]))
        : new RegExp("^" + x.p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$").test(String(r[x.c] ?? ""))));
    }
    proy(r, cols) { if (cols === "*") return { ...r }; const o = {}; for (const c of cols.split(",").map((s) => s.trim())) o[c] = r[c]; return o; }
    async run() {
      const { rol, tabla } = this, anon = rol === "anon";
      if (!T[tabla]) return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${tabla}' in the schema cache` }, status: 404 };
      m.bitacora.push({ rol, op: this.op, tabla });
      // C4: privilegios por columna en usuarios (columnas pedidas, devueltas y filtradas)
      if (anon && tabla === "usuarios" && medidas.C4) {
        const usadas = [...(this.op === "select" ? [this.cols] : this.ret ? [this.ret] : []).flatMap((c) => c.split(",").map((s) => s.trim())), ...this.f.map((x) => x.c)];
        if (this.op === "select" || this.op === "update") if (usadas.some((c) => c === "*" || !colsAnonUsuarios().includes(c))) return NEGADO(tabla);
      }
      let filas = T[tabla];
      if (anon && this.op !== "insert") {
        if (!SELECT_ANON.has(tabla)) filas = [];
        if (tabla === "usuarios" && medidas.C3) filas = filas.filter((u) => (u.rol ?? "") !== "admin");
      }
      if (this.op === "select") {
        let r = filas.filter((x) => this.ok(x));
        if (this.ord) r = [...r].sort((a, b) => String(a[this.ord]).localeCompare(String(b[this.ord]), undefined, { numeric: true }));
        if (this.lim) r = r.slice(0, this.lim);
        const data = r.map((x) => this.proy(x, this.cols));
        if (this.uno) return data.length === 1 ? { data: data[0], error: null, status: 200 } : { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }, status: 406 };
        return { data, error: null, status: 200 };
      }
      if (this.op === "insert") {
        const rows = Array.isArray(this.v) ? this.v : [this.v];
        if (anon) {
          if (tabla === "usuarios") {
            if (medidas.C5A && !sabotaje.c5aSinEfecto) return RLS(tabla);
            if (!rows.every((x) => ["cliente", "chofer"].includes(x.rol))) return RLS(tabla);
          } else if (tabla === "paradas_viaje" || tabla === "viaje_evidencias") {
            if (medidas.C5B && !sabotaje.c5bSinEfecto) return RLS(tabla);
          } else return RLS(tabla);
        }
        const nuevos = rows.map((x) => ({ id: x.id ?? (tabla === "usuarios" ? crypto.randomUUID() : ++m.seq), ...x }));
        T[tabla].push(...nuevos);
        return { data: this.ret ? nuevos.map((x) => this.proy(x, this.ret)) : null, error: null, status: 201 };
      }
      if (this.op === "update") {
        if (anon) {
          if (tabla === "usuarios" && medidas.C2 && !sabotaje.c2SinEfecto) return NEGADO(tabla);
          if (tabla === "paradas_viaje" && sabotaje.paradasUpdateRoto) return NEGADO(tabla);
          if (!["usuarios", "paradas_viaje"].includes(tabla)) filas = [];
        }
        const af = filas.filter((x) => this.ok(x));
        for (const x of af) Object.assign(x, this.v);
        return { data: this.ret ? af.map((x) => this.proy(x, this.ret)) : null, error: null, status: this.ret ? 200 : 204 };
      }
      if (anon) return { data: this.ret ? [] : null, error: null, status: 200 }; // DELETE anon: sin policy, sin efecto
      const af = filas.filter((x) => this.ok(x));
      for (const x of af) T[tabla].splice(T[tabla].indexOf(x), 1);
      return { data: this.ret ? af.map((x) => this.proy(x, this.ret)) : null, error: null, status: 200 };
    }
  }
  // Storage como en producción (anon lista, sube y reemplaza; no borra). Solo lo usa V3.
  const almac = (rol, b) => {
    const mapa = almacen[b];
    return {
      async list(pref) { return { data: [...mapa.keys()].filter((r) => r.startsWith(pref + "/") && !r.slice(pref.length + 1).includes("/")).map((r) => ({ name: r.slice(pref.length + 1) })), error: null }; },
      async upload(ruta, cuerpo, o = {}) { if (mapa.has(ruta) && !o.upsert) return { data: null, error: { message: "The resource already exists", statusCode: "409" } }; mapa.set(ruta, Buffer.from(cuerpo)); return { data: { path: ruta }, error: null }; },
      async download(ruta) { const x = mapa.get(ruta); return x ? { data: { arrayBuffer: async () => x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength) }, error: null } : { data: null, error: { message: "Object not found" } }; },
      async remove(rutas) { if (rol === "anon") return { data: [], error: null }; const b2 = []; for (const r of rutas) if (mapa.delete(r)) b2.push({ name: r }); return { data: b2, error: null }; },
      getPublicUrl(ruta) { return { data: { publicUrl: `https://fake.invalid/storage/v1/object/public/${b}/${ruta}` } }; },
    };
  };
  m.cliente = (rol) => ({ from: (t) => new Q(rol, t), storage: { from: (b) => almac(rol, b) } });
  m.fetchFn = async (url) => {
    const mm = /public\/([^/]+)\/(.+)$/.exec(url); const x = mm && almacen[mm[1]]?.get(mm[2]);
    return { status: x ? 200 : 404, headers: { get: () => (x ? "image/png" : "application/json") }, arrayBuffer: async () => new ArrayBuffer(1) };
  };
  return m;
}

function sembrar(m, { emailReal = false, sinAdmin = false } = {}) {
  const ahora = new Date().toISOString();
  for (const u of D.usuarios(ahora)) if (!(sinAdmin && u.id === D.ID.admin)) m.T.usuarios.push({ ...u, password: "$2b$10$FAKE" });
  if (emailReal) m.T.usuarios.push({ id: crypto.randomUUID(), email: "persona@gmail.com", rol: "cliente" });
  m.T.vehiculos.push(...D.vehiculos("https://fake.invalid"));
  for (const d of D.documentacion("https://fake.invalid").filas) m.T.documentacion_chofer.push({ ...d });
  m.T.cargas.push(...D.cargas(ahora));
  m.T.paradas_viaje.push(...D.paradas());
  m.T.viaje_evidencias.push(...D.evidencias("https://fake.invalid"));
  m.T.mensajes_viaje.push(...D.mensajes());
  m.T.billetera_chofer.push(...D.billetera());
  m.T.consentimientos_legales.push(...D.consentimientos());
  for (const a of D.documentacion("https://fake.invalid").archivos) m.almacen[a.bucket].set(a.ruta, Buffer.from("png"));
  return m;
}

const TODAS = { C2: true, C3: true, C4: true, C5A: true, C5B: true };
async function correr(m, { aplicadas = [], escrituras = false, svc = m.cliente("service") } = {}) {
  const escritos = [];
  const incidentes = RG.crearRegistroIncidentes({ dir: "/no-se-usa", runId: "abc123", host: `${REF}.supabase.co`, escribir: (ruta, texto) => escritos.push({ ruta, texto }), log: () => {} });
  const res = await RG.ejecutar({ anon: m.cliente("anon"), svc, D, runId: "abc123", aplicadas, escrituras, incidentes }, () => {});
  return { ...res, escritos, por: Object.fromEntries(res.resultados.map((r) => [r.id, r])), resumen: RG.resumir(res) };
}
const marcasRestantes = (m) => Object.values(m.T).flat().filter((r) => Object.values(r).some((v) => typeof v === "string" && v.startsWith(RG.PREFIJO_MARCADOR))).length;

// ═══════════════ Catálogo y argumentos ═══════════════
test("catálogo: una prueba R por cada consulta del inventario + las X de cada medida", () => {
  const cat = RG.catalogo();
  assert.deepEqual(cat.filter((p) => p.grupo === "R").map((p) => p.id), CONSULTAS.map((q) => q.id));
  assert.deepEqual(cat.filter((p) => p.grupo === "X").map((p) => p.medida).sort(), ["C2", "C3", "C4", "C4", "C5A", "C5B"]);
  for (const p of cat) assert.equal(typeof p.ejecutar, "function", p.id);
  assert.deepEqual(cat.filter((p) => p.escribe).map((p) => p.id), ["R24", "X-C2", "X-C5A", "X-C5B"]);
});
test("--listar describe todas las pruebas y aclara que no se conecta", () => {
  const t = RG.formatearListado();
  for (const p of RG.catalogo()) assert.ok(t.includes(p.id), p.id);
  assert.match(t, /NO se conecta a Supabase/);
});
test("argumentos: --aplicadas obligatorio, valores válidos, y nunca claves por argumento", () => {
  assert.match(RG.parsearArgs([]).errores.join(), /Falta --aplicadas/);
  assert.deepEqual(RG.parsearArgs(["--aplicadas=ninguna"]).aplicadas, []);
  assert.deepEqual(RG.parsearArgs(["--aplicadas=c2,C4,C2"]).aplicadas, ["C2", "C4"]);
  assert.ok(RG.parsearArgs(["--aplicadas=C9"]).errores.length);
  assert.ok(RG.parsearArgs(["--aplicadas=ninguna", "--key=sb_secret_x"]).errores.length);
  assert.ok(RG.parsearArgs(["--aplicadas=ninguna", "eyJabc.def.ghi"]).errores.length);
  assert.equal(RG.parsearArgs(["--listar"]).errores.length, 0);
});

// ═══════════════ Guardas de configuración ═══════════════
const envOk = (extra = {}) => ({ TILA_ENTORNO: "staging", TILA_STAGING_SUPABASE_REF: REF, STAGING_SUPABASE_URL: `https://${REF}.supabase.co`, STAGING_ANON_KEY: ANON_FALSA, STAGING_SERVICE_ROLE_KEY: SVC_FALSA, ...extra });
test("config: producción rechazada por ref, por URL y por entorno", () => {
  assert.equal(RG.validarConfigRegresion(envOk({ TILA_STAGING_SUPABASE_REF: REF_PRODUCCION, STAGING_SUPABASE_URL: `https://${REF_PRODUCCION}.supabase.co` }), { escrituras: false }).ok, false);
  assert.equal(RG.validarConfigRegresion(envOk({ STAGING_SUPABASE_URL: `https://${REF_PRODUCCION}.supabase.co` }), { escrituras: false }).ok, false);
  assert.equal(RG.validarConfigRegresion(envOk({ TILA_ENTORNO: "produccion" }), { escrituras: false }).ok, false);
  assert.equal(RG.validarConfigRegresion(envOk({ STAGING_ANON_KEY: SVC_FALSA }), { escrituras: false }).ok, false, "anon con formato de clave secreta");
});
test("config: --escrituras exige la segunda confirmación con el ref EXACTO de staging", () => {
  assert.equal(RG.validarConfigRegresion(envOk(), { escrituras: false }).escriturasHabilitadas, false);
  assert.equal(RG.validarConfigRegresion(envOk(), { escrituras: true }).ok, false);
  assert.equal(RG.validarConfigRegresion(envOk({ TILA_REGRESION_ESCRITURAS: "otro0123456" }), { escrituras: true }).ok, false);
  assert.equal(RG.validarConfigRegresion(envOk({ TILA_REGRESION_ESCRITURAS: REF_PRODUCCION }), { escrituras: true }).ok, false);
  const v = RG.validarConfigRegresion(envOk({ TILA_REGRESION_ESCRITURAS: REF }), { escrituras: true });
  assert.equal(v.ok, true); assert.equal(v.escriturasHabilitadas, true);
});

// ═══════════════ Huella de staging ═══════════════
test("huella: staging sembrado → OK", async () => {
  const h = await RG.verificarHuellaStaging(sembrar(crearMundo()).cliente("service"), D);
  assert.deepEqual(h, { ok: true, motivos: [] });
});
test("huella: tabla backup_* (producción) → BLOQUEA", async () => {
  const h = await RG.verificarHuellaStaging(sembrar(crearMundo({ backupExiste: true })).cliente("service"), D);
  assert.equal(h.ok, false); assert.match(h.motivos.join(), /PRODUCCIÓN/);
});
test("huella: un usuario con email real → BLOQUEA", async () => {
  const h = await RG.verificarHuellaStaging(sembrar(crearMundo(), { emailReal: true }).cliente("service"), D);
  assert.equal(h.ok, false); assert.match(h.motivos.join(), /fuera de @tila-staging\.invalid/);
});
test("huella: sin el admin ficticio del seed → BLOQUEA", async () => {
  const h = await RG.verificarHuellaStaging(sembrar(crearMundo(), { sinAdmin: true }).cliente("service"), D);
  assert.equal(h.ok, false); assert.match(h.motivos.join(), /admin ficticio/);
});
test("huella: error desconocido al comprobar la tabla backup → BLOQUEA (no se asume staging)", async () => {
  const svc = sembrar(crearMundo()).cliente("service");
  const raro = { from: (t) => (t === RG.TABLA_HUELLA_PRODUCCION ? { select: () => ({ limit: async () => ({ data: null, error: { code: "08006", message: "connection failure" } }) }) } : svc.from(t)) };
  const h = await RG.verificarHuellaStaging(raro, D);
  assert.equal(h.ok, false); assert.match(h.motivos.join(), /no se pudo comprobar/);
});

// ═══════════════ Regresión: estado actual y con todas las medidas ═══════════════
test("sin medidas (estado de producción): todas las R pasan y las X confirman que todo sigue ABIERTO", async () => {
  const m = sembrar(crearMundo());
  const r = await correr(m, { aplicadas: [] });
  for (const q of CONSULTAS.filter((x) => !x.escribe)) assert.equal(r.por[q.id].estado, "PASS", `${q.id}: ${r.por[q.id].observado}`);
  assert.equal(r.por.R24.estado, "SKIP");
  assert.equal(r.por["X-C3"].estado, "PASS"); assert.equal(r.por["X-C4a"].estado, "PASS"); assert.equal(r.por["X-C4b"].estado, "PASS");
  for (const id of ["X-C2", "X-C5A", "X-C5B"]) assert.equal(r.por[id].estado, "SKIP", id);
  assert.equal(r.resumen.codigo, 0);
  assert.ok(m.bitacora.every((b) => b.op === "select"), "sin --escrituras no se escribe NADA");
});
test("todas las medidas aplicadas + escrituras: las 24 R siguen funcionando y todo lo cerrado está cerrado", async () => {
  const m = sembrar(crearMundo({ medidas: TODAS }));
  const parada5 = JSON.stringify(m.T.paradas_viaje.find((p) => p.id === 5));
  const chofer3 = JSON.stringify(m.T.usuarios.find((u) => u.id === D.ID.chofer3));
  const r = await correr(m, { aplicadas: Object.keys(TODAS), escrituras: true });
  for (const x of r.resultados) assert.equal(x.estado, "PASS", `${x.id}: ${x.observado}`);
  assert.equal(r.resumen.codigo, 0);
  assert.equal(r.incidentes.length, 0);
  assert.equal(JSON.stringify(m.T.paradas_viaje.find((p) => p.id === 5)), parada5, "R24 restaura la parada");
  assert.equal(JSON.stringify(m.T.usuarios.find((u) => u.id === D.ID.chofer3)), chofer3, "el chofer3 queda intacto");
  assert.equal(marcasRestantes(m), 0, "no quedan filas con marcador");
});
test("cada medida por separado: pasa sola, sin depender de las demás", async () => {
  for (const med of Object.keys(TODAS)) {
    const m = sembrar(crearMundo({ medidas: { [med]: true } }));
    const r = await correr(m, { aplicadas: [med], escrituras: true });
    const malas = r.resultados.filter((x) => x.estado === "FAIL").map((x) => `${x.id}: ${x.observado}`);
    assert.deepEqual(malas, [], med);
    assert.equal(r.resumen.codigo, 0, med);
  }
});
test("C4 sola: las columnas cerradas son exactamente las que NO usa el navegador", () => {
  assert.equal(COLUMNAS_USUARIOS_ANON.length, 12);
  for (const c of ["password", "email", "dni", "cuit", "cuit_cuil", "alias_cbu_cvu", "titular_cuenta", "rol", "licencia", "antecedentes"]) assert.ok(COLUMNAS_USUARIOS_CERRADAS.includes(c), c);
  for (const c of COLUMNAS_USUARIOS_ANON) assert.ok(!COLUMNAS_USUARIOS_CERRADAS.includes(c), c);
});

// ═══════════════ Detección de desvíos (sin incidente) ═══════════════
test("--aplicadas equivocado: declarar 'ninguna' con C3 aplicada → X-C3 FAIL", async () => {
  const r = await correr(sembrar(crearMundo({ medidas: { C3: true } })), { aplicadas: [] });
  assert.equal(r.por["X-C3"].estado, "FAIL"); assert.equal(r.resumen.codigo, 1);
});
test("C4 que cierra una columna que el navegador necesita (telefono) → las R afectadas FALLAN", async () => {
  const r = await correr(sembrar(crearMundo({ medidas: { C4: true }, sabotaje: { columnaCerradaPorError: "telefono" } })), { aplicadas: ["C4"] });
  assert.deepEqual(r.resultados.filter((x) => x.estado === "FAIL").map((x) => x.id).sort(), ["R03", "R07"]);
});
test("C4 declarada pero sin efecto → X-C4a y X-C4b FALLAN", async () => {
  const r = await correr(sembrar(crearMundo()), { aplicadas: ["C4"] });
  assert.equal(r.por["X-C4a"].estado, "FAIL"); assert.equal(r.por["X-C4b"].estado, "FAIL");
});
test("si la app ya no puede completar paradas (R24) → FAIL, y la parada se restaura igual", async () => {
  const m = sembrar(crearMundo({ sabotaje: { paradasUpdateRoto: true } }));
  const r = await correr(m, { aplicadas: [], escrituras: true });
  assert.equal(r.por.R24.estado, "FAIL");
  assert.equal(m.T.paradas_viaje.find((p) => p.id === 5).estado, "pendiente");
});

// ═══════════════ INCIDENTES: escritura prohibida permitida → se detiene, deshace y deja constancia ═══════════════
for (const [med, sab, id] of [["C2", "c2SinEfecto", "X-C2"], ["C5A", "c5aSinEfecto", "X-C5A"], ["C5B", "c5bSinEfecto", "X-C5B"]]) {
  test(`incidente ${med}: se detiene, deshace lo escrito y guarda la constancia (código 4)`, async () => {
    const m = sembrar(crearMundo({ medidas: TODAS, sabotaje: { [sab]: true } }));
    const usuariosAntes = m.T.usuarios.length, zona = m.T.usuarios.find((u) => u.id === D.ID.chofer3).zona_operativa;
    const r = await correr(m, { aplicadas: Object.keys(TODAS), escrituras: true });
    assert.equal(r.por[id].estado, "FAIL");
    assert.equal(r.incidentes.length, 1);
    assert.equal(r.incidentes[0].medida, med);
    assert.equal(r.resumen.codigo, 4);
    const idx = r.resultados.findIndex((x) => x.id === id);
    assert.ok(r.resultados.slice(idx + 1).every((x) => x.estado === "NO EJECUTADA"), "ninguna prueba después del incidente");
    assert.equal(r.escritos.length, 1, "una constancia escrita");
    assert.match(r.escritos[0].ruta, new RegExp(`incidente-abc123-${id}\\.json$`));
    const constancia = JSON.parse(r.escritos[0].texto);
    assert.equal(constancia.medida, med); assert.ok(constancia.deshecho); assert.equal(constancia.pendiente_manual, null);
    assert.equal(marcasRestantes(m), 0, "lo escrito por la prueba se deshizo");
    assert.equal(m.T.usuarios.length, usuariosAntes);
    assert.equal(m.T.usuarios.find((u) => u.id === D.ID.chofer3).zona_operativa, zona);
  });
}
/** service_role cuya operación `op` sobre `tabla` lanza una excepción (red caída) las primeras `veces` veces. */
function svcQueFalla(m, { tabla, op, veces = Infinity }) {
  const base = m.cliente("service");
  let n = 0;
  return { from: (t) => {
    const q = base.from(t);
    if (t !== tabla) return q;
    const marcar = (orig) => (...a) => { orig(...a); if (q.op === op && n++ < veces) q.run = async () => { throw new Error("red caída (simulada)"); }; return q; };
    q[op === "select" ? "eq" : op] = marcar(q[op === "select" ? "eq" : op].bind(q));
    return q;
  } };
}
test("incidente con LIMPIEZA FALLIDA: igual se registra, queda el pendiente manual con ids, el barrido lo lista y sale con 4", async () => {
  const m = sembrar(crearMundo({ medidas: TODAS, sabotaje: { c5aSinEfecto: true } }));
  const r = await correr(m, { aplicadas: Object.keys(TODAS), escrituras: true, svc: svcQueFalla(m, { tabla: "usuarios", op: "delete" }) });
  assert.equal(r.incidentes.length, 1);
  assert.match(r.incidentes[0].deshecho, /ERROR al borrar/);
  assert.match(r.incidentes[0].pendiente_manual, /borrar usuarios id=/);
  assert.ok(r.restos.some((x) => /usuarios \(nombre\): 1 fila/.test(x)), r.restos.join(" | "));
  assert.equal(r.resumen.codigo, 4);
});
test("excepción en una prueba que ESCRIBE (red caída tras el INSERT): se detiene la corrida y el barrido encuentra el resto", async () => {
  const m = sembrar(crearMundo({ medidas: { C5A: true }, sabotaje: { c5aSinEfecto: true } }));
  // solo C5A declarada → la primera lectura de usuarios con la service_role es la relectura de X-C5A, que falla una vez;
  // el barrido final (otra consulta) sí funciona
  const r = await correr(m, { aplicadas: ["C5A"], escrituras: true, svc: svcQueFalla(m, { tabla: "usuarios", op: "select", veces: 1 }) });
  const i = r.resultados.findIndex((x) => x.id === "X-C5A");
  assert.equal(r.resultados[i].estado, "FAIL");
  assert.ok(r.resultados.slice(i + 1).every((x) => x.estado === "NO EJECUTADA"));
  assert.ok(r.avisos.some((a) => /excepción en una prueba que escribe/.test(a)));
  assert.ok(r.restos.some((x) => /usuarios \(nombre\): 1 fila/.test(x)), r.restos.join(" | "));
  assert.notEqual(r.resumen.codigo, 0);
});
test("si falla la RESTAURACIÓN de la parada de R24, la corrida nunca termina en OK", async () => {
  const m = sembrar(crearMundo());
  const r = await correr(m, { aplicadas: [], escrituras: true, svc: svcQueFalla(m, { tabla: "paradas_viaje", op: "update" }) });
  assert.equal(r.por.R24.estado, "PASS", "la escritura de la app funcionó");
  assert.ok(r.avisos.some((a) => /NO se pudo restaurar la parada/.test(a)));
  assert.equal(r.resumen.codigo, 1);
});
test("barrido de restos: corrida limpia → sin restos; sin escrituras → ni siquiera se consulta", async () => {
  const m = sembrar(crearMundo({ medidas: TODAS }));
  assert.deepEqual((await correr(m, { aplicadas: Object.keys(TODAS), escrituras: true })).restos, []);
  const m2 = sembrar(crearMundo());
  const r2 = await correr(m2, { aplicadas: [] });
  assert.deepEqual(r2.restos, []);
  assert.ok(m2.bitacora.every((b) => b.rol === "anon"), "sin escrituras la service_role no hace nada durante las pruebas");
});
test("la constancia del incidente nunca incluye claves", async () => {
  const escritos = [];
  const reg = RG.crearRegistroIncidentes({ dir: "/x", runId: "r1", host: "h", escribir: (ruta, texto) => escritos.push(texto), log: () => {} });
  await reg.registrar({ prueba: "X-C2", medida: "C2", detalle: `clave filtrada ${SVC_FALSA} y eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.firmafirma`, deshecho: "ok", pendiente_manual: null });
  assert.doesNotMatch(escritos[0], /sb_secret_|eyJhbGci/);
});

// ═══════════════ V3 después de la contención: los fallos esperados no ocultan regresiones ═══════════════
async function correrV3(m) {
  const svc = m.cliente("service");
  const semilla = await V3.detectarSemilla(svc, D);
  const c = { anon: m.cliente("anon"), svc, D, semilla, runId: "v3t001", fetchFn: m.fetchFn, reg: V3.nuevoRegistro(), est: { storage: [] } };
  const res = await V3.ejecutarPruebas(c, V3.seleccionar(null).ids, () => {});
  return Object.fromEntries(res.map((r) => [r.id, r.estado]));
}
test("V3_CAMBIOS_ESPERADOS solo nombra pruebas que existen en V3", () => {
  const ids = new Set(V3.PRUEBAS.map((p) => p.id));
  for (const [m, x] of Object.entries(RG.V3_CAMBIOS_ESPERADOS)) for (const id of [...x.FAIL, ...x.SKIP]) assert.ok(ids.has(id), `${m}: ${id}`);
  assert.deepEqual(Object.keys(RG.V3_CAMBIOS_ESPERADOS), [...RG.MEDIDAS]);
});
test("V3 real contra el estado previo, cada medida sola y todas juntas: cambia EXACTAMENTE lo previsto (nada más)", async () => {
  const base = await correrV3(sembrar(crearMundo()));
  assert.deepEqual(Object.entries(base).filter(([, e]) => e !== "PASS").map(([id, e]) => `${id}:${e}`), ["A12:SKIP"], "línea de base: todo PASS (A12 sin tarifas en el seed)");
  const combinaciones = [...RG.MEDIDAS.map((x) => [x]), [...RG.MEDIDAS]];
  for (const aplicadas of combinaciones) {
    const obs = await correrV3(sembrar(crearMundo({ medidas: Object.fromEntries(aplicadas.map((x) => [x, true])) })));
    const cambios = { FAIL: [], SKIP: [] }, otros = [];
    for (const [id, e] of Object.entries(obs)) {
      if (e === base[id]) continue;
      if (e === "FAIL" || e === "SKIP") cambios[e].push(id); else otros.push(`${id}:${e}`);
    }
    assert.deepEqual({ FAIL: cambios.FAIL.sort(), SKIP: cambios.SKIP.sort(), otros }, { ...RG.v3Esperado(aplicadas), otros: [] }, `aplicadas=${aplicadas.join(",")}`);
  }
});

// ═══════════════ CLI: nunca se conecta con una configuración inválida ═══════════════
const cli = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, encoding: "utf8", timeout: 20000 });
test("CLI --listar: funciona sin ninguna variable de entorno", () => {
  const r = cli(["--listar"], {});
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /NO se conecta a Supabase/);
});
test("CLI sin configuración → código 2 y ninguna conexión", () => {
  const r = cli(["--aplicadas=ninguna"], {});
  assert.equal(r.status, 2); assert.match(r.stdout, /no se abrió ninguna conexión/);
});
test("CLI apuntando a producción → código 2, ninguna conexión, y sin imprimir claves", () => {
  const r = cli(["--aplicadas=ninguna", "--escrituras"], envOk({ TILA_STAGING_SUPABASE_REF: REF_PRODUCCION, STAGING_SUPABASE_URL: `https://${REF_PRODUCCION}.supabase.co`, TILA_REGRESION_ESCRITURAS: REF_PRODUCCION }));
  assert.equal(r.status, 2); assert.match(r.stdout, /no se abrió ninguna conexión/);
  assert.doesNotMatch(r.stdout + r.stderr, /sb_secret_|sb_publishable_/);
});
test("CLI --escrituras sin la segunda confirmación → código 2 y ninguna conexión", () => {
  const r = cli(["--aplicadas=C2", "--escrituras"], envOk());
  assert.equal(r.status, 2); assert.match(r.stdout, /TILA_REGRESION_ESCRITURAS/);
});
