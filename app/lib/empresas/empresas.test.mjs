import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validarCuit, normalizarCuit, formatearCuit } from "./cuit.ts";
import { permisosEfectivos, tienePermiso, rolesValidosParaTipo, PERMISOS, ROLES_EMPRESA } from "./permisos.ts";
import { autorizarEmpresa, misEmpresas } from "./autorizarEmpresa.ts";
import { clienteDeEmpresa, validarCampos, ErrorAislamiento, columnaEmpresaEnCargas } from "./consultasEmpresa.ts";
import { resolverContextoChofer, procesarCambioContexto } from "./contextoChofer.ts";
import { ESTADOS_VIAJE_ACTIVOS } from "./estadosViaje.ts";
import { crearDb } from "./dbFalsa.testutil.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../../..");
const AHORA = new Date("2026-10-10T12:00:00.000Z");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ═══════════════ Escenario: dos transportistas, una dadora, una suspendida; chofer en DOS empresas ═══════════════
const U = {
  titularA: uid(1), adminA: uid(2), despA: uid(3), choferMulti: uid(4), titularB: uid(5), dadoraTit: uid(6),
  independiente: uid(7), eliminado: uid(8), suspendidoA: uid(9), desvinculadoA: uid(10), titularS: uid(11), choferPendiente: uid(12),
};
const E = { A: uid(101), B: uid(102), D: uid(103), S: uid(104), P: uid(105) };

function escenario() {
  const usuario = (id, rol, extra = {}) => ({ id, rol, eliminado: false, estado_aprobacion: rol === "chofer" ? "aprobado" : null, vehiculo_activo_id: null, ...extra });
  const empresa = (id, tipo, estado, extra = {}) => ({ id, tipo, estado_verificacion: estado, politica_aceptacion: "ambos", razon_social: `Empresa ${id.slice(-3)}`, ...extra });
  const miembro = (e, u, roles, estado = "activo") => ({ id: `${e}:${u}`, empresa_id: e, usuario_id: u, roles, estado });
  const vehiculo = (id, empresa_id, extra = {}) => ({ id, empresa_id, chofer_id: null, estado_validacion: "aprobado", disponibilidad: "disponible", seguro_vencimiento: "2027-06-30", vtv_rto_vencimiento: "2027-06-30", patente: `P${id}`, ...extra });
  const hab = (e, c, v, extra = {}) => ({ id: `${e}:${c}:${v}`, empresa_id: e, chofer_id: c, vehiculo_id: v, desde: "2026-01-01T00:00:00Z", hasta: null, ...extra });
  return crearDb({
    usuarios: [
      usuario(U.titularA, "chofer"), usuario(U.adminA, "transportista"), usuario(U.despA, "transportista"),
      usuario(U.choferMulti, "chofer"), usuario(U.titularB, "transportista"), usuario(U.dadoraTit, "cliente"),
      usuario(U.independiente, "chofer", { vehiculo_activo_id: 900 }), usuario(U.eliminado, "chofer", { eliminado: true }),
      usuario(U.suspendidoA, "chofer"), usuario(U.desvinculadoA, "chofer"), usuario(U.titularS, "transportista"),
      usuario(U.choferPendiente, "chofer", { estado_aprobacion: "pendiente" }),
    ],
    empresas: [empresa(E.A, "transportista", "aprobada"), empresa(E.B, "transportista", "aprobada", { politica_aceptacion: "despachante" }),
      empresa(E.D, "dadora", "pendiente"), empresa(E.S, "transportista", "suspendida"), empresa(E.P, "transportista", "pendiente")],
    empresa_miembros: [
      miembro(E.A, U.titularA, ["titular", "chofer"]), miembro(E.A, U.adminA, ["administrador"]), miembro(E.A, U.despA, ["despachante"]),
      miembro(E.A, U.choferMulti, ["chofer"]), miembro(E.B, U.choferMulti, ["chofer"]), miembro(E.B, U.titularB, ["titular"]),
      miembro(E.D, U.dadoraTit, ["titular"]), miembro(E.A, U.suspendidoA, ["chofer"], "suspendido"),
      miembro(E.A, U.desvinculadoA, ["chofer"], "desvinculado"), miembro(E.S, U.titularS, ["titular", "chofer"]),
      miembro(E.P, U.choferMulti, ["chofer"]), miembro(E.A, U.choferPendiente, ["chofer"]),
    ],
    vehiculos: [
      { id: 900, chofer_id: U.independiente, empresa_id: null, estado_validacion: "aprobado", disponibilidad: "disponible" },
      vehiculo(101, E.A), vehiculo(102, E.A, { disponibilidad: "mantenimiento" }), vehiculo(103, E.A, { seguro_vencimiento: "2026-10-01" }),
      vehiculo(104, E.A, { estado_validacion: "pendiente" }), vehiculo(105, E.A), vehiculo(201, E.B), vehiculo(501, E.P),
    ],
    flota_habilitaciones: [
      hab(E.A, U.choferMulti, 101), hab(E.A, U.titularA, 105), hab(E.A, U.choferMulti, 102), hab(E.A, U.choferMulti, 103),
      hab(E.A, U.choferMulti, 104), hab(E.B, U.choferMulti, 201), hab(E.A, U.choferMulti, 105, { hasta: "2026-09-01T00:00:00Z" }),
      hab(E.P, U.choferMulti, 501), hab(E.A, U.choferPendiente, 101),
    ],
    documentacion_empresa: [{ id: "d1", empresa_id: E.A, tipo: "habilitacion", vencimiento: "2027-01-01", estado_validacion: "aprobado" }],
    chofer_contexto: [],
    cargas: [{ id: 1, chofer_id: U.independiente, estado: "En ruta", empresa_transportista_id: null }],
    empresa_depositos: [{ id: "dep-D", empresa_id: E.D, nombre: "Central", direccion: "Calle 1" }, { id: "dep-X", empresa_id: E.A, nombre: "Ajeno", direccion: "Calle 2" }],
  });
}

// ═══════════════ CUIT ═══════════════
test("CUIT: válidos reales (AFIP 33-69345023-9, 30-50001091-2), con o sin guiones", () => {
  assert.deepEqual(validarCuit("33-69345023-9"), { ok: true, cuit: "33693450239" });
  assert.deepEqual(validarCuit("30500010912"), { ok: true, cuit: "30500010912" });
  assert.equal(normalizarCuit(" 30.50001091-2 "), "30500010912");
  assert.equal(formatearCuit("30500010912"), "30-50001091-2");
});
test("CUIT: dígito verificador incorrecto, prefijo inválido, largo o tipo inválido → rechazado", () => {
  for (const malo of ["30500010913", "33693450238", "99500010912", "3050001091", "305000109122", "abc", null, 30500010912, ""]) {
    assert.equal(validarCuit(malo).ok, false, String(malo));
  }
});

// ═══════════════ Permisos (puros) ═══════════════
test("permisos: varios roles se SUMAN; el titular que conduce tiene gestión + conducir", () => {
  const p = permisosEfectivos({ tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["titular", "chofer"] });
  for (const x of ["gestionar_miembros", "configurar_politica", "despachar", "conducir"]) assert.ok(p.has(x), x);
  const solo = permisosEfectivos({ tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["chofer"] });
  assert.deepEqual([...solo].sort(), ["conducir", "ver_empresa"]);
  const desp = permisosEfectivos({ tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["despachante"] });
  assert.deepEqual([...desp].sort(), ["despachar", "ver_empresa", "ver_viajes_empresa"]);
});
test("permisos: solo el titular configura la política de aceptación; el administrador no", () => {
  const base = { tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: "activo" };
  assert.equal(tienePermiso({ ...base, roles: ["titular"] }, "configurar_politica"), true);
  assert.equal(tienePermiso({ ...base, roles: ["administrador"] }, "configurar_politica"), false);
});
test("permisos: verificación obligatoria — sin empresa aprobada no se despacha ni se conduce", () => {
  for (const estado of ["pendiente", "rechazada", "suspendida"]) {
    const p = permisosEfectivos({ tipo: "transportista", estadoEmpresa: estado, estadoMiembro: "activo", roles: ["titular", "chofer"] });
    assert.ok(!p.has("despachar") && !p.has("conducir"), estado);
  }
});
test("permisos: dadora pendiente puede publicar; rechazada o suspendida no", () => {
  const t = (estado) => tienePermiso({ tipo: "dadora", estadoEmpresa: estado, estadoMiembro: "activo", roles: ["titular"] }, "publicar_cargas");
  assert.equal(t("pendiente"), true); assert.equal(t("aprobada"), true);
  assert.equal(t("rechazada"), false); assert.equal(t("suspendida"), false);
});
test("permisos: empresa suspendida → solo lectura; miembro no activo → nada; roles de transportista en una dadora se ignoran", () => {
  const s = permisosEfectivos({ tipo: "transportista", estadoEmpresa: "suspendida", estadoMiembro: "activo", roles: ["titular"] });
  assert.deepEqual([...s].sort(), ["ver_empresa", "ver_liquidaciones", "ver_viajes_empresa"]);
  for (const est of ["suspendido", "desvinculado", "invitado", "", undefined]) {
    assert.equal(permisosEfectivos({ tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: est, roles: ["titular"] }).size, 0, String(est));
  }
  const d = permisosEfectivos({ tipo: "dadora", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["chofer", "despachante"] });
  assert.equal(d.size, 0);
  assert.equal(rolesValidosParaTipo(["titular", "chofer"], "transportista"), true);
  assert.equal(rolesValidosParaTipo(["chofer"], "dadora"), false);
  assert.equal(rolesValidosParaTipo(["titular", "titular"], "transportista"), false);
  assert.equal(rolesValidosParaTipo(["admin"], "transportista"), false);
});
test("permisos: datos inesperados (tipo, estado o roles basura) → ningún permiso (falla cerrada)", () => {
  assert.equal(permisosEfectivos({ tipo: "otra", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["titular"] }).size, 0);
  assert.equal(permisosEfectivos({ tipo: "transportista", estadoEmpresa: "APROBADA", estadoMiembro: "activo", roles: ["titular"] }).size, 0);
  assert.equal(permisosEfectivos({ tipo: "transportista", estadoEmpresa: "aprobada", estadoMiembro: "activo", roles: ["superadmin", 1, null] }).size, 0);
  assert.ok(PERMISOS.length >= 10 && ROLES_EMPRESA.length === 4);
});

// ═══════════════ Autorización por pertenencia y aislamiento ═══════════════
test("autorizar: miembro con permiso → ok con su empresa, roles y permisos", async () => {
  const r = await autorizarEmpresa(escenario(), U.titularA, E.A, "gestionar_flota");
  assert.equal(r.ok, true); assert.equal(r.empresa.id, E.A); assert.deepEqual(r.roles, ["titular", "chofer"]);
});
test("aislamiento: un miembro de A NO accede a B (404, igual que si no existiera)", async () => {
  const db = escenario();
  for (const [u, e] of [[U.titularA, E.B], [U.adminA, E.B], [U.titularB, E.A], [U.dadoraTit, E.A]]) {
    const r = await autorizarEmpresa(db, u, e, "ver_empresa");
    assert.deepEqual(r, { ok: false, status: 404, error: "Empresa no encontrada" }, `${u} → ${e}`);
  }
  const inexistente = await autorizarEmpresa(db, U.titularA, uid(999), "ver_empresa");
  assert.deepEqual(inexistente, { ok: false, status: 404, error: "Empresa no encontrada" }, "misma respuesta: no se revela qué empresas existen");
});
test("aislamiento: el chofer en DOS empresas accede a cada una solo con sus permisos de chofer", async () => {
  const db = escenario();
  assert.equal((await autorizarEmpresa(db, U.choferMulti, E.A, "conducir")).ok, true);
  assert.equal((await autorizarEmpresa(db, U.choferMulti, E.B, "conducir")).ok, true);
  assert.equal((await autorizarEmpresa(db, U.choferMulti, E.A, "despachar")).status, 403);
  assert.equal((await autorizarEmpresa(db, U.choferMulti, E.B, "gestionar_flota")).status, 403);
});
test("autorizar: sin sesión, usuario eliminado, id inválido o empresaId basura → rechazado", async () => {
  const db = escenario();
  assert.equal((await autorizarEmpresa(db, null, E.A, "ver_empresa")).status, 401);
  assert.equal((await autorizarEmpresa(db, U.eliminado, E.A, "ver_empresa")).status, 401);
  assert.equal((await autorizarEmpresa(db, "no-es-uuid", E.A, "ver_empresa")).status, 401);
  assert.equal((await autorizarEmpresa(db, uid(777), E.A, "ver_empresa")).status, 401, "usuario inexistente");
  for (const basura of [undefined, null, "", "x", 123, { id: E.A }, [E.A], `${E.A}' or 1=1`]) {
    assert.equal((await autorizarEmpresa(db, U.titularA, basura, "ver_empresa")).status, 404, String(basura));
  }
});
test("autorizar: pertenencia suspendida → 403; desvinculada → 404; sin permiso → 403; empresa sin verificar → mensaje claro", async () => {
  const db = escenario();
  assert.equal((await autorizarEmpresa(db, U.suspendidoA, E.A, "conducir")).status, 403);
  assert.equal((await autorizarEmpresa(db, U.desvinculadoA, E.A, "ver_empresa")).status, 404);
  assert.equal((await autorizarEmpresa(db, U.despA, E.A, "gestionar_miembros")).status, 403);
  const p = await autorizarEmpresa(db, U.choferMulti, E.P, "conducir");
  assert.equal(p.status, 403); assert.match(p.error, /verificada por TILA/);
  const s = await autorizarEmpresa(db, U.titularS, E.S, "gestionar_flota");
  assert.equal(s.status, 403); assert.match(s.error, /suspendida/);
});
test("autorizar: las consultas a empresa_miembros SIEMPRE filtran por el usuario de la SESIÓN", async () => {
  const db = escenario();
  await autorizarEmpresa(db, U.choferMulti, E.A, "ver_empresa");
  const q = db.log.find((x) => x.tabla === "empresa_miembros");
  assert.ok(q.filtros.some((f) => f.t === "eq" && f.c === "usuario_id" && f.v === U.choferMulti));
  assert.ok(q.filtros.some((f) => f.t === "eq" && f.c === "empresa_id" && f.v === E.A));
});
test("autorizar: si la base devolviera una fila de OTRO usuario (defensa en profundidad) → 404", async () => {
  const db = escenario();
  const real = db.from;
  const db2 = { from: (t) => {
    const q = real(t);
    if (t !== "empresa_miembros") return q;
    q.eq = function () { return this; }; // simula un filtro roto: devuelve la primera fila de la tabla
    q.maybeSingle = function () { this.uno = null; this.lim = 1; const p = this.run(); return { then: (a, b) => p.then((r) => ({ data: r.data?.[0] ?? null, error: null })).then(a, b) }; };
    return q;
  } };
  const r = await autorizarEmpresa(db2, U.titularB, E.A, "ver_empresa");
  assert.equal(r.ok, false);
});
test("misEmpresas: solo las pertenencias ACTIVAS del usuario de la sesión", async () => {
  const db = escenario();
  const r = await misEmpresas(db, U.choferMulti);
  assert.deepEqual(r.empresas.map((x) => x.empresa_id).sort(), [E.A, E.B, E.P].sort());
  assert.deepEqual((await misEmpresas(db, U.independiente)).empresas, []);
  assert.deepEqual((await misEmpresas(db, U.desvinculadoA)).empresas, []);
  assert.equal((await misEmpresas(db, null)).status, 401);
});

// ═══════════════ Cliente acotado a una empresa ═══════════════
test("clienteDeEmpresa: SELECT siempre filtrado por la empresa autorizada", async () => {
  const db = escenario();
  const c = clienteDeEmpresa(db, { id: E.D, tipo: "dadora" });
  const r = await c.select("empresa_depositos", "id, empresa_id");
  assert.deepEqual(r.data.map((x) => x.id), ["dep-D"], "no aparece el depósito de otra empresa");
  const r2 = await c.select("empresa_depositos").eq("id", "dep-X");
  assert.deepEqual(r2.data, [], "pedir por id una fila ajena no la devuelve");
});
test("clienteDeEmpresa: INSERT fija la empresa en el servidor y rechaza filas para otra empresa", async () => {
  const db = escenario();
  const c = clienteDeEmpresa(db, { id: E.D, tipo: "dadora" });
  await c.insert("empresa_depositos", { nombre: "Nuevo", direccion: "Calle 3" });
  assert.equal(db.T.empresa_depositos.at(-1).empresa_id, E.D);
  assert.throws(() => c.insert("empresa_depositos", { nombre: "X", direccion: "Y", empresa_id: E.A }), ErrorAislamiento);
});
test("clienteDeEmpresa: UPDATE/DELETE no alcanzan filas ajenas ni pueden mover filas a otra empresa", async () => {
  const db = escenario();
  const c = clienteDeEmpresa(db, { id: E.D, tipo: "dadora" });
  await c.update("empresa_depositos", { nombre: "Hackeado" }).eq("id", "dep-X");
  assert.equal(db.T.empresa_depositos.find((x) => x.id === "dep-X").nombre, "Ajeno");
  await c.delete("empresa_depositos").eq("id", "dep-X");
  assert.ok(db.T.empresa_depositos.some((x) => x.id === "dep-X"));
  assert.throws(() => c.update("empresa_depositos", { empresa_id: E.A }), ErrorAislamiento);
  assert.throws(() => c.update("empresa_depositos", { id: "otro" }), ErrorAislamiento);
});
test("clienteDeEmpresa: tablas fuera del módulo, historial append-only y billetera no modificable", () => {
  const c = clienteDeEmpresa(escenario(), { id: E.A, tipo: "transportista" });
  for (const t of ["usuarios", "billetera_chofer", "mensajes_viaje", "consentimientos_legales"]) assert.throws(() => c.select(t), ErrorAislamiento, t);
  assert.throws(() => c.update("viaje_asignaciones", { motivo: "x" }), ErrorAislamiento);
  assert.throws(() => c.update("billetera_empresa", { monto: 1 }), ErrorAislamiento);
  assert.throws(() => c.delete("vehiculos"), ErrorAislamiento);
  assert.throws(() => c.insert("empresas", { razon_social: "x" }), ErrorAislamiento);
  assert.throws(() => clienteDeEmpresa(escenario(), null), ErrorAislamiento);
});
test("clienteDeEmpresa: en cargas la columna depende del tipo (dadora = cliente, transportista = titular del servicio)", async () => {
  assert.equal(columnaEmpresaEnCargas("dadora"), "empresa_cliente_id");
  assert.equal(columnaEmpresaEnCargas("transportista"), "empresa_transportista_id");
  const db = escenario();
  db.T.cargas.push({ id: 2, chofer_id: U.choferMulti, estado: "En ruta", empresa_transportista_id: E.B });
  const r = await clienteDeEmpresa(db, { id: E.A, tipo: "transportista" }).select("cargas");
  assert.deepEqual(r.data, [], "la carga de la empresa B no aparece para A");
  assert.deepEqual(db.log.at(-1).filtros, [{ t: "eq", c: "empresa_transportista_id", v: E.A }]);
  await clienteDeEmpresa(db, { id: E.D, tipo: "dadora" }).select("cargas");
  assert.deepEqual(db.log.at(-1).filtros, [{ t: "eq", c: "empresa_cliente_id", v: E.D }]);
  assert.throws(() => clienteDeEmpresa(db, { id: E.A, tipo: "transportista" }).insert("cargas", {}), ErrorAislamiento, "las cargas no se crean por este camino");
});
test("validarCampos: lista blanca; nunca acepta identificadores que decide el servidor", () => {
  assert.deepEqual(validarCampos({ nombre: "a" }, ["nombre"]), { ok: true, datos: { nombre: "a" } });
  for (const k of ["empresa_id", "usuario_id", "chofer_id", "x-user-id", "estado_verificacion", "id", "roles_efectivos"]) {
    const r = validarCampos({ nombre: "a", [k]: "x" }, ["nombre"]);
    assert.equal(r.ok, false, k); assert.match(r.error, /identificadores enviados por el navegador/);
  }
  assert.equal(validarCampos({ otro: 1 }, ["nombre"]).ok, false);
  for (const malo of [null, [], "x", 3]) assert.equal(validarCampos(malo, ["nombre"]).ok, false);
});

// ═══════════════ Contexto operativo del chofer ═══════════════
test("contexto: chofer sin fila = INDEPENDIENTE con su vehículo activo (compatibilidad total con hoy)", async () => {
  const r = await resolverContextoChofer(escenario(), U.independiente, AHORA);
  assert.deepEqual(r, { ok: true, contexto: { modo: "independiente", empresaId: null, vehiculoId: 900 } });
});
test("contexto: cuentas que no son de chofer o sin sesión → rechazado", async () => {
  const db = escenario();
  assert.equal((await resolverContextoChofer(db, U.adminA, AHORA)).status, 403);
  assert.equal((await resolverContextoChofer(db, null, AHORA)).status, 401);
});
test("cambio de contexto válido a empresa A y luego a B (chofer en dos empresas); se guarda para el usuario de la sesión", async () => {
  const db = escenario();
  const a = await procesarCambioContexto(db, U.choferMulti, { empresa_id: E.A, vehiculo_id: 101 }, AHORA);
  assert.deepEqual(a, { ok: true, contexto: { modo: "empresa", empresaId: E.A, vehiculoId: 101, politicaAceptacion: "ambos" } });
  const b = await procesarCambioContexto(db, U.choferMulti, { empresa_id: E.B, vehiculo_id: 201 }, AHORA);
  assert.equal(b.contexto.modo, "empresa"); assert.equal(b.contexto.politicaAceptacion, "despachante");
  assert.equal(db.T.chofer_contexto.length, 1); assert.equal(db.T.chofer_contexto[0].usuario_id, U.choferMulti);
  const ind = await procesarCambioContexto(db, U.choferMulti, { empresa_id: null }, AHORA);
  assert.equal(ind.contexto.modo, "independiente");
});
test("cambio de contexto: cada incompatibilidad se rechaza con un motivo claro", async () => {
  const casos = [
    [U.choferMulti, { empresa_id: E.A, vehiculo_id: 201 }, /no pertenece a la empresa/],          // vehículo de OTRA empresa
    [U.choferMulti, { empresa_id: E.A, vehiculo_id: 102 }, /no está disponible/],
    [U.choferMulti, { empresa_id: E.A, vehiculo_id: 103 }, /vencidos/],
    [U.choferMulti, { empresa_id: E.A, vehiculo_id: 104 }, /no está aprobado/],
    [U.choferMulti, { empresa_id: E.A, vehiculo_id: 105 }, /No estás habilitado/],                  // habilitación vencida
    [U.choferMulti, { empresa_id: E.P, vehiculo_id: 501 }, /verificada por TILA/],                  // empresa pendiente
    [U.choferMulti, { empresa_id: E.D, vehiculo_id: 101 }, /No pertenecés/],                        // no es miembro de la dadora
    [U.suspendidoA, { empresa_id: E.A, vehiculo_id: 101 }, /no está activo/],
    [U.choferPendiente, { empresa_id: E.A, vehiculo_id: 101 }, /no está aprobada/],
    [U.adminA, { empresa_id: E.A, vehiculo_id: 101 }, /Solo para cuentas de chofer/],
  ];
  for (const [u, body, re] of casos) {
    const r = await procesarCambioContexto(escenario(), u, body, AHORA);
    assert.equal(r.ok, false, JSON.stringify(body)); assert.match(r.error, re, JSON.stringify(body));
  }
});
test("cambio de contexto: el body no puede elegir el usuario ni traer identificadores ajenos", async () => {
  const db = escenario();
  const r = await procesarCambioContexto(db, U.choferMulti, { empresa_id: E.A, vehiculo_id: 101, usuario_id: U.titularA }, AHORA);
  assert.equal(r.status, 400); assert.match(r.error, /identificadores enviados por el navegador/);
  assert.equal(db.T.chofer_contexto.length, 0);
  for (const malo of [{ empresa_id: "x", vehiculo_id: 101 }, { empresa_id: E.A, vehiculo_id: "101" }, { empresa_id: E.A }, { empresa_id: null, vehiculo_id: 900 }, null]) {
    assert.equal((await procesarCambioContexto(db, U.choferMulti, malo, AHORA)).status, 400, JSON.stringify(malo));
  }
});
test("cambio de contexto: bloqueado con viajes en curso (de cualquier contexto)", async () => {
  const r = await procesarCambioContexto(escenario(), U.independiente, { empresa_id: null }, AHORA);
  assert.equal(r.status, 409);
});
test("cambio de contexto: un vehículo de empresa no puede quedar elegido por dos choferes", async () => {
  const db = escenario();
  assert.equal((await procesarCambioContexto(db, U.choferMulti, { empresa_id: E.A, vehiculo_id: 101 }, AHORA)).ok, true);
  db.T.flota_habilitaciones.push({ id: "h-t", empresa_id: E.A, chofer_id: U.titularA, vehiculo_id: 101, desde: "2026-01-01T00:00:00Z", hasta: null });
  const r = await procesarCambioContexto(db, U.titularA, { empresa_id: E.A, vehiculo_id: 101 }, AHORA);
  assert.equal(r.status, 409); assert.match(r.error, /otro chofer/);
});
test("contexto guardado que dejó de ser válido (empresa suspendida después) → `invalido`, nunca cae en silencio a independiente", async () => {
  const db = escenario();
  await procesarCambioContexto(db, U.choferMulti, { empresa_id: E.A, vehiculo_id: 101 }, AHORA);
  db.T.empresas.find((x) => x.id === E.A).estado_verificacion = "suspendida";
  const r = await resolverContextoChofer(db, U.choferMulti, AHORA);
  assert.equal(r.contexto.modo, "invalido"); assert.match(r.contexto.motivo, /verificada/);
  db.T.empresas.find((x) => x.id === E.A).estado_verificacion = "aprobada";
  db.T.documentacion_empresa[0].vencimiento = "2026-10-01";
  const r2 = await resolverContextoChofer(db, U.choferMulti, AHORA);
  assert.equal(r2.contexto.modo, "invalido"); assert.match(r2.contexto.motivo, /documentación vencida/);
});

// ═══════════════ Controles estáticos ═══════════════
const ARCHIVOS_NUEVOS = ["app/lib/auth/requerirSesion.ts", ...readdirSync(AQUI).filter((f) => f.endsWith(".ts")).map((f) => `app/lib/empresas/${f}`)];
test("ninguna biblioteca nueva lee x-user-id, ni usa el cliente anon, ni crea su propio cliente de Supabase", () => {
  for (const f of ARCHIVOS_NUEVOS) {
    const src = readFileSync(join(RAIZ, f), "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    assert.doesNotMatch(src, /headers\.get\(\s*["']x-user-id["']\s*\)/, f);
    assert.doesNotMatch(src, /lib\/supabase["']|NEXT_PUBLIC_SUPABASE_ANON_KEY|createClient\(/, f);
  }
});
test("los estados activos coinciden con la app y con los índices de la migración de la fase 1", () => {
  const lista = (s) => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const activa = /const ESTADOS_ACTIVOS = \[([\s\S]*?)\]/.exec(readFileSync(join(RAIZ, "app/api/cargas/activa/route.ts"), "utf8"))[1];
  assert.deepEqual([...ESTADOS_VIAJE_ACTIVOS].sort(), lista(activa));
  const mig = readFileSync(join(RAIZ, "supabase/migrations/20261009_modulo_empresas_modelo.sql"), "utf8");
  const idx = /cargas_un_viaje_activo_por_vehiculo[\s\S]*?estado IN \(([^)]*)\)/.exec(mig)[1];
  assert.deepEqual([...idx.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), [...ESTADOS_VIAJE_ACTIVOS].sort());
});
// Fase 3: los únicos puntos de integración con código EXISTENTE son la publicación de cargas (atribución a una empresa
// dadora, con sesión firmada) y su lógica. Cualquier otro archivo existente que importe el módulo es un cambio no previsto.
// Pre-fase 5: las lecturas de vehículos por servidor (cierre de `vehiculos_select_anon`) usan requerirSesion; ver
// app/lib/seguridadVehiculos.test.mjs.
const INTEGRACIONES_PERMITIDAS = [
  "app/api/cargas/publicar/route.ts", "app/lib/publicarCargaServidor.ts",
  "app/api/chofer/vehiculos/route.ts", "app/api/cargas/vehiculos-cliente/route.ts",
  // Cierre de vehículos y documentación (lecturas y subidas firmadas con sesión estricta; ver
  // docs/seguridad/05-CIERRE-VEHICULOS-DOCUMENTACION.md) y suspensión de las empresas de un titular suspendido.
  "app/api/chofer/documentacion/route.ts", "app/api/chofer/archivos/subida/route.ts", "app/api/cargas/evidencia/subida/route.ts",
  "app/api/admin/choferes/[id]/documentacion/route.ts", "app/api/admin/evidencias/route.ts",
  "app/api/admin/usuarios/[id]/estado/route.ts",
  // Cliente suspendido: historial y cancelación solo con sesión firmada y auditoría (revisión final pre-fase 5).
  "app/api/cargas/cancelar-cliente/route.ts", "app/api/cargas/historial-cliente/route.ts",
  // Eliminación de cuentas (docs/seguridad/09-ELIMINACION-CUENTAS.md): solo sesión firmada, nunca x-user-id.
  "app/api/cuenta/eliminacion/route.ts", "app/api/admin/eliminaciones/route.ts",
  "app/api/admin/eliminaciones/[id]/route.ts", "app/api/admin/eliminaciones/vencimientos/route.ts",
  // Moderación del chat (política UGC de Google Play, app/lib/moderacion): solo sesión firmada, nunca x-user-id.
  "app/api/chat/reportes/route.ts", "app/api/chat/bloqueos/route.ts",
  "app/api/admin/reportes-contenido/route.ts", "app/api/admin/reportes-contenido/[id]/route.ts",
  // Cierre de datos personales (nombre, teléfono, batería): solo partes del viaje o admin, con sesión firmada.
  "app/api/usuarios/contrapartes/route.ts",
];
test("compatibilidad: fuera de las rutas nuevas, solo la publicación de cargas importa el módulo de servidor", () => {
  const ref = /(lib\/|["']\.\/)empresas\/|requerirSesion/;
  const encontrados = [];
  const revisar = (dir) => {
    for (const n of readdirSync(join(RAIZ, dir), { withFileTypes: true })) {
      const p = `${dir}/${n.name}`;
      if (n.isDirectory()) { if (!["node_modules", "empresas"].includes(n.name)) revisar(p); continue; }
      if (!/\.(ts|tsx)$/.test(n.name) || p.startsWith("app/lib/empresas/") || p === "app/lib/auth/requerirSesion.ts") continue;
      if (ref.test(readFileSync(join(RAIZ, p), "utf8"))) encontrados.push(p);
    }
  };
  revisar("app");
  assert.deepEqual(encontrados.sort(), [...INTEGRACIONES_PERMITIDAS].sort());
});
