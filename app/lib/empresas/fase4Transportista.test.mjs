import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { procesarRegistroTransportista, procesarCrearTransportista } from "./registroTransportista.ts";
import {
  procesarListarMiembros, procesarEditarMiembro, procesarCrearInvitacion, procesarListarInvitaciones, procesarRevocarInvitacion,
  procesarVerInvitacion, procesarAceptarInvitacion, procesarRechazarInvitacion, procesarRegistroConInvitacion, hashToken,
} from "./miembrosEmpresa.ts";
import { procesarEditarEmpresa, procesarSolicitarSubida, procesarConfirmarDocumento } from "./gestionDadora.ts";
import { procesarVerificarEmpresa, DOCS_OBLIGATORIOS } from "./adminEmpresas.ts";
import { autorizarEmpresa, misEmpresas } from "./autorizarEmpresa.ts";
import { motivoContextoInvalido } from "./contextoChofer.ts";
import { digitoVerificadorCuit } from "./cuit.ts";
import { crearDb } from "./dbFalsa.testutil.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../../..");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = {
  titularT: uid(1), adminT: uid(2), despT: uid(3), choferA: uid(4), choferTitular: uid(5), choferNuevo: uid(6),
  cliente: uid(7), cuentaEmpresa: uid(8), admin: uid(9), titularOtra: uid(10), titularD: uid(11), suspendidoT: uid(12), exT: uid(13),
};
const E = { T: uid(101), T2: uid(102), OTRA: uid(103), D: uid(104) };
const CUIT_T = `3071111111${digitoVerificadorCuit("3071111111")}`;
const CUIT_D = `3072222222${digitoVerificadorCuit("3072222222")}`;
const CUIT_NUEVO = `3073333333${digitoVerificadorCuit("3073333333")}`;
const AHORA = new Date("2026-10-10T12:00:00Z");
const TOKEN_FIJO = "A".repeat(43);

function escenario(opciones = {}) {
  const u = (id, rol, extra = {}) => ({ id, rol, eliminado: false, estado_aprobacion: rol === "chofer" ? "aprobado" : null, email: `${id.slice(-3)}@x.com`, dni: null, ...extra });
  const m = (empresa_id, usuario_id, roles, estado = "activo") => ({ id: `${empresa_id.slice(-3)}-${usuario_id.slice(-3)}`, empresa_id, usuario_id, roles, estado, baja_at: estado === "desvinculado" ? "2026-01-01T00:00:00Z" : null });
  return crearDb({
    usuarios: [
      u(U.titularT, "empresa"), u(U.adminT, "empresa"), u(U.despT, "empresa"), u(U.choferA, "chofer", { dni: "30111222" }),
      u(U.choferTitular, "chofer"), u(U.choferNuevo, "chofer", { email: "nuevo@x.com", dni: "30999888" }), u(U.cliente, "cliente"),
      u(U.cuentaEmpresa, "empresa"), u(U.admin, "admin"), u(U.titularOtra, "empresa"), u(U.titularD, "cliente"),
      u(U.suspendidoT, "chofer"), u(U.exT, "chofer"),
    ],
    empresas: [
      { id: E.T, tipo: "transportista", cuit: CUIT_T, razon_social: "Transportes T SRL", estado_verificacion: "pendiente", politica_aceptacion: "ambos" },
      { id: E.T2, tipo: "transportista", cuit: "30999999999", razon_social: "Fletes Dos SA", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
      { id: E.OTRA, tipo: "transportista", cuit: "20000000001", razon_social: "Ajena SA", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
      { id: E.D, tipo: "dadora", cuit: CUIT_D, razon_social: "Dadora SA", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
    ],
    empresa_miembros: [
      m(E.T, U.titularT, ["titular"]), m(E.T, U.adminT, ["administrador"]), m(E.T, U.despT, ["despachante"]), m(E.T, U.choferA, ["chofer"]),
      m(E.T, U.suspendidoT, ["chofer"], "suspendido"), m(E.T, U.exT, ["chofer"], "desvinculado"),
      m(E.T2, U.choferTitular, ["titular", "chofer"]), m(E.T2, U.choferA, ["chofer"]),
      m(E.OTRA, U.titularOtra, ["titular"]), m(E.D, U.titularD, ["titular"]),
    ],
    empresa_invitaciones: [],
    documentacion_empresa: [],
    chofer_contexto: [
      { usuario_id: U.choferA, empresa_id: E.T, vehiculo_id: 77 },
    ],
    flota_habilitaciones: [
      { id: "h1", empresa_id: E.T, chofer_id: U.choferA, vehiculo_id: 77, desde: "2026-01-01T00:00:00Z", hasta: null },
      { id: "h2", empresa_id: E.T2, chofer_id: U.choferA, vehiculo_id: 88, desde: "2026-01-01T00:00:00Z", hasta: null },
    ],
    cargas: [
      { id: 500, chofer_id: U.choferA, estado: "En ruta", empresa_transportista_id: E.T2 },
      { id: 501, chofer_id: U.choferA, estado: "Viaje finalizado", empresa_transportista_id: E.T },
    ],
    vehiculos: [],
    consentimientos: [],
  }, { unicos: { usuarios: [["email"]], empresas: [["cuit", "tipo"]], empresa_miembros: [["empresa_id", "usuario_id"]] }, ...opciones });
}
const deps = (db, { consent = null } = {}) => ({
  db, hashPassword: async (p) => `$2b$10$hash-de-${p.length}`,
  registrarConsentimiento: async (id) => { db.T.consentimientos.push(id); return consent; },
});
const alta = (extra = {}) => ({
  cuit: CUIT_NUEVO, razon_social: "Camiones del Sur SRL", contacto_nombre: "Luis Gómez", telefono: "+54 11 4444 0000",
  email: "Luis@Sur.com", password: "clave-segura-9", direccion_fiscal: "Ruta 3 km 50", acepta_terminos: true, ...extra,
});
const datosEmpresa = (extra = {}) => ({
  cuit: CUIT_NUEVO, razon_social: "Mi Flete SRL", contacto_nombre: "Pepe", telefono: "1144445555", direccion_fiscal: "Calle 1", ...extra,
});
const conteo = (db) => ({ u: db.T.usuarios.length, e: db.T.empresas.length, m: db.T.empresa_miembros.length, c: db.T.consentimientos.length });
const miembro = (db, e, u) => db.T.empresa_miembros.find((x) => x.empresa_id === e && x.usuario_id === u);
const invitacionDirecta = (db, extra = {}) => {
  const fila = { id: uid(900 + db.T.empresa_invitaciones.length), empresa_id: E.T, email: null, dni: null, roles: ["despachante"], token_hash: hashToken(TOKEN_FIJO),
    estado: "pendiente", expira_at: "2026-10-15T00:00:00Z", ...extra };
  db.T.empresa_invitaciones.push(fila);
  return fila;
};

// ═══════════════ Registro público de transportista ═══════════════
test("registro: cuenta `empresa` con bcrypt, empresa transportista PENDIENTE, solo titular y consentimiento", async () => {
  const db = escenario();
  const r = await procesarRegistroTransportista(deps(db), alta());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const u = db.T.usuarios.find((x) => x.email === "luis@sur.com");
  assert.equal(u.rol, "empresa");
  assert.match(u.password, /^\$2b\$/);
  const e = db.T.empresas.find((x) => x.cuit === CUIT_NUEVO && x.tipo === "transportista");
  assert.equal(e.politica_aceptacion, "ambos");
  assert.equal(e.estado_verificacion, undefined, "el estado lo pone la base (default pendiente), nunca el navegador");
  assert.deepEqual(miembro(db, e.id, u.id).roles, ["titular"]);
  assert.deepEqual(db.T.consentimientos, [u.id]);
  assert.equal(r.usuarioId, u.id);
  assert.doesNotMatch(JSON.stringify(r.body), /password|hash/);
});

test("registro: el navegador no elige rol, estado ni ids; validaciones de CUIT, política, contraseña y términos", async () => {
  for (const extra of [{ rol: "admin" }, { estado_verificacion: "aprobada" }, { empresa_id: E.T }, { roles: ["titular"] }, { conduce: true }]) {
    const db = escenario(); const antes = conteo(db);
    const r = await procesarRegistroTransportista(deps(db), alta(extra));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.deepEqual(conteo(db), antes);
  }
  for (const [extra, re] of [[{ cuit: "30712345670" }, /dígito verificador/], [{ politica_aceptacion: "todos" }, /Política/], [{ password: "corta" }, /al menos 8/],
    [{ acepta_terminos: false }, /Términos/], [{ email: "x" }, /email/i], [{ razon_social: "" }, /razón social/i]]) {
    const r = await procesarRegistroTransportista(deps(escenario()), alta(extra));
    assert.equal(r.status, 400); assert.match(r.body.error, re);
  }
});

test("registro: email usado o CUIT transportista ya registrado → 409; el CUIT de una DADORA no impide registrarse como transportista", async () => {
  let db = escenario();
  assert.equal((await procesarRegistroTransportista(deps(db), alta({ email: "001@x.com" }))).status, 409);
  db = escenario();
  assert.equal((await procesarRegistroTransportista(deps(db), alta({ cuit: CUIT_T }))).status, 409);
  db = escenario();
  assert.equal((await procesarRegistroTransportista(deps(db), alta({ cuit: CUIT_D }))).status, 201);
});

test("registro: si falla la empresa, la pertenencia o el consentimiento, se compensa y no queda nada a medias", async () => {
  for (const fallarEn of ["empresas:insert", "empresa_miembros:insert"]) {
    const db = escenario({ fallarEn: new Set([fallarEn]) }); const antes = conteo(db);
    const r = await procesarRegistroTransportista(deps(db), alta());
    assert.equal(r.status, 500, fallarEn);
    assert.deepEqual(conteo(db), antes, fallarEn);
  }
  const db = escenario(); const antes = conteo(db);
  const r = await procesarRegistroTransportista(deps(db, { consent: "falla" }), alta());
  assert.equal(r.status, 500);
  assert.deepEqual({ ...conteo(db), c: antes.c }, antes);
});

// ═══════════════ Alta desde una cuenta existente (titular que también maneja) ═══════════════
test("desde cuenta: un CHOFER registra su transportista y queda titular + chofer con la MISMA cuenta; su modo independiente no cambia", async () => {
  const db = escenario();
  const antesUsuario = { ...db.T.usuarios.find((x) => x.id === U.choferNuevo) };
  const r = await procesarCrearTransportista(db, U.choferNuevo, { ...datosEmpresa(), conduce: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const e = db.T.empresas.find((x) => x.id === r.body.empresa.id);
  assert.equal(e.tipo, "transportista");
  assert.equal(e.creada_por, U.choferNuevo);
  assert.deepEqual(miembro(db, e.id, U.choferNuevo).roles, ["titular", "chofer"]);
  assert.deepEqual(db.T.usuarios.find((x) => x.id === U.choferNuevo), antesUsuario, "la cuenta de chofer (rol, aprobación, vehículo) queda igual");
  assert.equal(db.T.chofer_contexto.some((x) => x.usuario_id === U.choferNuevo), false, "sin contexto de empresa = sigue independiente");
  // Sin `conduce` queda solo titular.
  const db2 = escenario();
  const r2 = await procesarCrearTransportista(db2, U.choferNuevo, datosEmpresa());
  assert.deepEqual(miembro(db2, r2.body.empresa.id, U.choferNuevo).roles, ["titular"]);
});

test("desde cuenta: sin sesión 401; admin 403; conducir exige cuenta de chofer; ya titular de una transportista 409; ids del navegador 400", async () => {
  const db = escenario();
  assert.equal((await procesarCrearTransportista(db, null, datosEmpresa())).status, 401);
  assert.equal((await procesarCrearTransportista(db, U.admin, datosEmpresa())).status, 403);
  const e = await procesarCrearTransportista(db, U.cuentaEmpresa, { ...datosEmpresa(), conduce: true });
  assert.equal(e.status, 400); assert.match(e.body.error, /cuenta de chofer/);
  assert.equal((await procesarCrearTransportista(db, U.cliente, datosEmpresa())).status, 201, "un dador puede ser titular (sin conducir)");
  assert.equal((await procesarCrearTransportista(db, U.choferTitular, datosEmpresa({ cuit: CUIT_D }))).status, 409, "ya es titular de T2");
  for (const extra of [{ roles: ["titular", "chofer"] }, { empresa_id: E.T }, { usuario_id: U.admin }]) {
    assert.equal((await procesarCrearTransportista(escenario(), U.choferNuevo, { ...datosEmpresa(), ...extra })).status, 400);
  }
});

// ═══════════════ Permisos y verificación obligatoria ═══════════════
test("verificación: con la transportista PENDIENTE nadie despacha ni conduce; aprobada, cada rol obtiene lo suyo (varios roles = unión)", async () => {
  const db = escenario();
  for (const [u, p] of [[U.titularT, "despachar"], [U.despT, "despachar"], [U.choferA, "conducir"]]) {
    const a = await autorizarEmpresa(db, u, E.T, p);
    assert.equal(a.ok, false); assert.equal(a.status, 403); assert.match(a.error, /verificada/);
  }
  assert.equal((await autorizarEmpresa(db, U.titularT, E.T, "gestionar_miembros")).ok, true, "pendiente: puede armar su equipo");
  const doble = await autorizarEmpresa(db, U.choferTitular, E.T2, "conducir");
  assert.equal(doble.ok, true);
  for (const p of ["gestionar_miembros", "despachar", "configurar_politica", "conducir"]) assert.ok(doble.permisos.has(p), p);
  const motivo = await motivoContextoInvalido(db, { id: U.choferA, rol: "chofer", estado_aprobacion: "aprobado" }, E.T, 77, AHORA);
  assert.match(motivo, /verificada/);
});

test("multi-empresa: un chofer ve cada empresa con sus roles y permisos propios; el rol de la cuenta viene del servidor", async () => {
  const r = await misEmpresas(escenario(), U.choferA);
  assert.equal(r.rol, "chofer");
  const porId = Object.fromEntries(r.empresas.map((e) => [e.empresa_id, e]));
  assert.deepEqual(Object.keys(porId).sort(), [E.T, E.T2].sort());
  assert.equal(porId[E.T].permisos.includes("conducir"), false);
  assert.equal(porId[E.T2].permisos.includes("conducir"), true);
});

// ═══════════════ Aislamiento ═══════════════
test("aislamiento: un titular de OTRA empresa no ve ni toca miembros ni invitaciones ajenas (404, sin revelar existencia)", async () => {
  const db = escenario();
  assert.equal((await procesarListarMiembros(db, U.titularOtra, E.T)).status, 404);
  assert.equal((await procesarListarInvitaciones(db, U.titularOtra, E.T)).status, 404);
  assert.equal((await procesarCrearInvitacion(db, U.titularOtra, E.T, { email: "a@b.com", roles: ["chofer"] })).status, 404);
  assert.equal((await procesarEditarMiembro(db, U.titularOtra, E.T, U.choferA, { estado: "suspendido" })).status, 404);
  // Desde SU empresa tampoco alcanza a un usuario que no es su miembro.
  assert.equal((await procesarEditarMiembro(db, U.titularOtra, E.OTRA, U.choferA, { estado: "suspendido" })).status, 404);
  assert.equal(miembro(db, E.T, U.choferA).estado, "activo");
  assert.equal(miembro(db, E.T2, U.choferA).estado, "activo");
  // Toda consulta a empresa_miembros/empresa_invitaciones va filtrada por la empresa autorizada o por el usuario de la sesión.
  for (const q of db.log.filter((x) => ["empresa_miembros", "empresa_invitaciones"].includes(x.tabla))) {
    assert.ok(q.filtros.some((f) => f.c === "empresa_id" || f.c === "usuario_id" || f.c === "token_hash"), JSON.stringify(q));
  }
});

test("permisos: despachante y chofer no gestionan miembros (403); una dadora no usa miembros/invitaciones de transportista (400)", async () => {
  const db = escenario();
  assert.equal((await procesarListarMiembros(db, U.despT, E.T)).status, 403);
  assert.equal((await procesarCrearInvitacion(db, U.choferA, E.T, { email: "a@b.com", roles: ["chofer"] })).status, 403);
  assert.equal((await procesarListarMiembros(db, U.titularD, E.D)).status, 400);
  const lista = await procesarListarMiembros(db, U.titularT, E.T);
  assert.equal(lista.status, 200);
  assert.equal(lista.body.miembros.some((x) => x.usuario_id === U.exT), false, "los desvinculados no se listan");
  assert.doesNotMatch(JSON.stringify(lista.body), /password|dni|cuit_cuil|alias_cbu/);
});

// ═══════════════ Gestión de miembros ═══════════════
test("jerarquía: el administrador no toca al titular ni a otros administradores ni otorga administrador; el titular no se quita ni se suspende", async () => {
  const db = escenario();
  assert.equal((await procesarEditarMiembro(db, U.adminT, E.T, U.titularT, { roles: ["titular", "despachante"] })).status, 403);
  assert.equal((await procesarEditarMiembro(db, U.adminT, E.T, U.adminT, { roles: ["despachante"] })).status, 403, "no se edita a sí mismo");
  assert.equal((await procesarEditarMiembro(db, U.adminT, E.T, U.despT, { roles: ["administrador"] })).status, 403);
  assert.equal((await procesarEditarMiembro(db, U.adminT, E.T, U.despT, { roles: ["despachante", "chofer"] })).status, 409, "chofer exige cuenta de chofer");
  assert.equal((await procesarEditarMiembro(db, U.titularT, E.T, U.despT, { roles: ["titular"] })).status, 400, "titular no se otorga");
  assert.equal((await procesarEditarMiembro(db, U.titularT, E.T, U.titularT, { roles: ["administrador"] })).status, 400, "titular no se quita");
  assert.equal((await procesarEditarMiembro(db, U.titularT, E.T, U.titularT, { estado: "suspendido" })).status, 400);
  assert.equal((await procesarEditarMiembro(db, U.titularT, E.T, U.despT, { roles: ["despachante"], empresa_id: E.OTRA })).status, 400);
  const ok = await procesarEditarMiembro(db, U.titularT, E.T, U.despT, { roles: ["despachante", "administrador"] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(miembro(db, E.T, U.despT).roles, ["despachante", "administrador"]);
  assert.equal((await procesarEditarMiembro(db, U.adminT, E.T, U.choferA, { roles: ["chofer", "despachante"] })).status, 200, "admin sí gestiona choferes");
});

test("titular que maneja: activa y desactiva su propio rol de chofer (solo con cuenta de chofer)", async () => {
  const db = escenario();
  assert.equal((await procesarEditarMiembro(db, U.choferTitular, E.T2, U.choferTitular, { roles: ["titular"] })).status, 200);
  assert.deepEqual(miembro(db, E.T2, U.choferTitular).roles, ["titular"]);
  assert.equal((await procesarEditarMiembro(db, U.choferTitular, E.T2, U.choferTitular, { roles: ["titular", "chofer"] })).status, 200);
  assert.deepEqual(miembro(db, E.T2, U.choferTitular).roles, ["titular", "chofer"]);
  const r = await procesarEditarMiembro(db, U.titularT, E.T, U.titularT, { roles: ["titular", "chofer"] });
  assert.equal(r.status, 409, "una cuenta `empresa` no puede tener el rol chofer");
});

test("viajes en curso: no se quita el rol chofer ni se suspende/desvincula a quien tiene viajes ACTIVOS de esa empresa", async () => {
  const db = escenario();
  for (const body of [{ roles: ["despachante"] }, { estado: "suspendido" }, { estado: "desvinculado" }]) {
    const r = await procesarEditarMiembro(db, U.choferTitular, E.T2, U.choferA, body);
    assert.equal(r.status, 409, JSON.stringify(body)); assert.match(r.body.error, /en curso/);
  }
  assert.deepEqual(miembro(db, E.T2, U.choferA), { ...miembro(db, E.T2, U.choferA), roles: ["chofer"], estado: "activo" });
});

test("al perder `conducir` en una empresa: su contexto de ESA empresa vuelve a independiente y se cierran SOLO sus habilitaciones de esa empresa", async () => {
  const db = escenario();
  const r = await procesarEditarMiembro(db, U.titularT, E.T, U.choferA, { estado: "desvinculado" }, AHORA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const m = miembro(db, E.T, U.choferA);
  assert.equal(m.estado, "desvinculado"); assert.equal(m.baja_at, AHORA.toISOString());
  assert.deepEqual(db.T.chofer_contexto.find((x) => x.usuario_id === U.choferA), { usuario_id: U.choferA, empresa_id: null, vehiculo_id: null });
  assert.equal(db.T.flota_habilitaciones.find((x) => x.id === "h1").hasta, AHORA.toISOString());
  assert.equal(db.T.flota_habilitaciones.find((x) => x.id === "h2").hasta, null, "la habilitación en la OTRA empresa sigue");
  assert.equal(miembro(db, E.T2, U.choferA).estado, "activo", "sigue siendo chofer de la otra empresa");
  assert.equal((await procesarEditarMiembro(db, U.titularT, E.T, U.choferA, { estado: "activo" })).status, 404, "desvinculado: solo con nueva invitación");
});

test("concurrencia: si el miembro cambió entre la lectura y la escritura, no se pisa (409)", async () => {
  const db = escenario();
  const from = db.from;
  db.from = (t) => {
    const q = from(t);
    if (t === "empresa_miembros") {
      const update = q.update.bind(q);
      q.update = (v) => { miembro(db, E.T, U.despT).estado = "suspendido"; return update(v); };
    }
    return q;
  };
  const r = await procesarEditarMiembro(db, U.titularT, E.T, U.despT, { roles: ["despachante", "administrador"] });
  assert.equal(r.status, 409);
  assert.deepEqual(miembro(db, E.T, U.despT).roles, ["despachante"]);
});

// ═══════════════ Invitaciones: la empresa ═══════════════
test("invitar: token de 256 bits devuelto UNA vez, en la base solo su SHA-256; vence en 7 días; empresa e invitante los fija el servidor", async () => {
  const db = escenario();
  const r = await procesarCrearInvitacion(db, U.titularT, E.T, { email: "Nuevo@X.com", roles: ["chofer"] }, AHORA);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.token, /^[A-Za-z0-9_-]{43}$/);
  const fila = db.T.empresa_invitaciones.at(-1);
  assert.equal(fila.token_hash, hashToken(r.body.token));
  assert.match(fila.token_hash, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(db.T.empresa_invitaciones).includes(r.body.token), false);
  assert.equal(fila.empresa_id, E.T); assert.equal(fila.invitado_por, U.titularT); assert.equal(fila.email, "nuevo@x.com");
  assert.equal(Date.parse(fila.expira_at) - AHORA.getTime(), 7 * 86_400_000);
  const l = await procesarListarInvitaciones(db, U.titularT, E.T, AHORA);
  assert.doesNotMatch(JSON.stringify(l.body), /token/);
});

test("invitar: validaciones, solo el titular invita administradores, sin duplicados pendientes ni miembros activos", async () => {
  const db = escenario();
  const inv = (u, body) => procesarCrearInvitacion(db, u, E.T, body, AHORA);
  assert.equal((await inv(U.titularT, { roles: ["chofer"] })).status, 400);
  assert.equal((await inv(U.titularT, { email: "a@b.com", roles: ["titular"] })).status, 400);
  assert.equal((await inv(U.titularT, { email: "a@b.com", roles: [] })).status, 400);
  assert.equal((await inv(U.titularT, { dni: "12", roles: ["chofer"] })).status, 400);
  assert.equal((await inv(U.titularT, { email: "a@b.com", roles: ["chofer"], empresa_id: E.OTRA })).status, 400);
  assert.equal((await inv(U.adminT, { email: "a@b.com", roles: ["administrador"] })).status, 403);
  assert.equal((await inv(U.adminT, { email: "a@b.com", roles: ["despachante"] })).status, 201);
  assert.equal((await inv(U.titularT, { email: "A@B.com", roles: ["chofer"] })).status, 409, "ya hay una pendiente");
  assert.equal((await inv(U.titularT, { email: "004@x.com", roles: ["despachante"] })).status, 409, "choferA ya es miembro activo");
  assert.equal((await inv(U.titularT, { dni: "30.111.222", roles: ["despachante"] })).status, 409, "también por DNI");
  assert.equal((await inv(U.titularT, { email: "013@x.com", roles: ["chofer"] })).status, 201, "un ex miembro sí puede ser invitado de nuevo");
});

test("revocar: solo invitaciones pendientes de la PROPIA empresa", async () => {
  const db = escenario();
  const ajena = invitacionDirecta(db, { empresa_id: E.OTRA });
  const propia = invitacionDirecta(db, { token_hash: hashToken("B".repeat(43)) });
  assert.equal((await procesarRevocarInvitacion(db, U.titularT, E.T, ajena.id)).status, 404);
  assert.equal(ajena.estado, "pendiente");
  assert.equal((await procesarRevocarInvitacion(db, U.titularT, E.T, propia.id)).status, 200);
  assert.equal(propia.estado, "revocada");
  assert.equal((await procesarRevocarInvitacion(db, U.titularT, E.T, propia.id)).status, 404);
});

// ═══════════════ Invitaciones: la persona invitada ═══════════════
test("ver: sin token válido 404; con token muestra empresa y roles sin datos personales; vencida → 410 y queda `vencida`", async () => {
  const db = escenario();
  invitacionDirecta(db, { email: "nuevo@x.com", roles: ["chofer"] });
  assert.equal((await procesarVerInvitacion(db, { token: "x" }, AHORA)).status, 404);
  assert.equal((await procesarVerInvitacion(db, { token: "C".repeat(43) }, AHORA)).status, 404);
  const r = await procesarVerInvitacion(db, { token: TOKEN_FIJO }, AHORA);
  assert.equal(r.status, 200);
  assert.equal(r.body.empresa.razon_social, "Transportes T SRL");
  assert.equal(r.body.requiere_cuenta_chofer, true); assert.equal(r.body.puede_crear_cuenta, false);
  assert.doesNotMatch(JSON.stringify(r.body), /nuevo@x\.com|token_hash|empresa_id|cuit/);
  const v = await procesarVerInvitacion(db, { token: TOKEN_FIJO }, new Date("2026-11-01T00:00:00Z"));
  assert.equal(v.status, 410);
  assert.equal(db.T.empresa_invitaciones[0].estado, "vencida");
});

test("aceptar: solo la persona invitada (email o DNI de SU cuenta); el rol chofer exige cuenta de chofer; un token sirve una vez", async () => {
  const db = escenario();
  const inv = invitacionDirecta(db, { dni: "30999888", roles: ["chofer"] });
  assert.equal((await procesarAceptarInvitacion(db, null, { token: TOKEN_FIJO }, AHORA)).status, 401);
  assert.equal((await procesarAceptarInvitacion(db, U.admin, { token: TOKEN_FIJO }, AHORA)).status, 403);
  const otro = await procesarAceptarInvitacion(db, U.choferTitular, { token: TOKEN_FIJO }, AHORA);
  assert.equal(otro.status, 403); assert.equal(inv.estado, "pendiente");
  const ok = await procesarAceptarInvitacion(db, U.choferNuevo, { token: TOKEN_FIJO }, AHORA);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(miembro(db, E.T, U.choferNuevo).roles, ["chofer"]);
  assert.equal(inv.estado, "aceptada"); assert.equal(inv.aceptada_por, U.choferNuevo);
  assert.equal((await procesarAceptarInvitacion(db, U.choferNuevo, { token: TOKEN_FIJO }, AHORA)).status, 404);

  const db2 = escenario();
  invitacionDirecta(db2, { email: "008@x.com", roles: ["chofer"] });
  const r = await procesarAceptarInvitacion(db2, U.cuentaEmpresa, { token: TOKEN_FIJO }, AHORA);
  assert.equal(r.status, 409); assert.match(r.body.error, /cuenta de chofer/);
  assert.equal(miembro(db2, E.T, U.cuentaEmpresa), undefined);
});

test("aceptar: miembro activo suma roles; ex miembro vuelve con los roles invitados; suspendido no puede (409) y la invitación sigue pendiente", async () => {
  let db = escenario();
  invitacionDirecta(db, { email: "004@x.com", roles: ["despachante"] });
  assert.equal((await procesarAceptarInvitacion(db, U.choferA, { token: TOKEN_FIJO }, AHORA)).status, 200);
  assert.deepEqual(miembro(db, E.T, U.choferA).roles, ["chofer", "despachante"]);

  db = escenario();
  invitacionDirecta(db, { email: "013@x.com", roles: ["despachante"] });
  assert.equal((await procesarAceptarInvitacion(db, U.exT, { token: TOKEN_FIJO }, AHORA)).status, 200);
  const ex = miembro(db, E.T, U.exT);
  assert.deepEqual([ex.estado, ex.roles, ex.baja_at], ["activo", ["despachante"], null]);

  db = escenario();
  const inv = invitacionDirecta(db, { email: "012@x.com", roles: ["despachante"] });
  assert.equal((await procesarAceptarInvitacion(db, U.suspendidoT, { token: TOKEN_FIJO }, AHORA)).status, 409);
  assert.equal(inv.estado, "pendiente");
  assert.equal(miembro(db, E.T, U.suspendidoT).estado, "suspendido");
});

test("aceptar: si falla el alta de la pertenencia, la invitación vuelve a pendiente", async () => {
  const db = escenario({ fallarEn: new Set(["empresa_miembros:insert"]) });
  const inv = invitacionDirecta(db, { dni: "30999888", roles: ["chofer"] });
  assert.equal((await procesarAceptarInvitacion(db, U.choferNuevo, { token: TOKEN_FIJO }, AHORA)).status, 500);
  assert.equal(inv.estado, "pendiente"); assert.equal(inv.aceptada_por, null);
});

test("rechazar: solo la persona invitada", async () => {
  const db = escenario();
  const inv = invitacionDirecta(db, { email: "nuevo@x.com", roles: ["chofer"] });
  assert.equal((await procesarRechazarInvitacion(db, U.choferA, { token: TOKEN_FIJO }, AHORA)).status, 403);
  assert.equal((await procesarRechazarInvitacion(db, U.choferNuevo, { token: TOKEN_FIJO }, AHORA)).status, 200);
  assert.equal(inv.estado, "rechazada");
});

test("registro con invitación: crea cuenta `empresa` con el email INVITADO y la acepta; no para choferes ni por DNI; compensa si falla", async () => {
  const cuerpo = (extra = {}) => ({ token: TOKEN_FIJO, nombre: "Marta", telefono: "1155556666", password: "clave-larga-1", acepta_terminos: true, ...extra });
  let db = escenario();
  const inv = invitacionDirecta(db, { email: "marta@x.com", roles: ["despachante"] });
  const r = await procesarRegistroConInvitacion(deps(db), cuerpo(), AHORA);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const u = db.T.usuarios.find((x) => x.email === "marta@x.com");
  assert.equal(u.rol, "empresa"); assert.match(u.password, /^\$2b\$/);
  assert.deepEqual(miembro(db, E.T, u.id).roles, ["despachante"]);
  assert.equal(inv.estado, "aceptada");
  assert.equal((await procesarRegistroConInvitacion(deps(db), cuerpo(), AHORA)).status, 404, "token usado");

  for (const [extra, status] of [[{ email: "otro@x.com" }, 400], [{ rol: "admin" }, 400], [{ password: "corta" }, 400], [{ acepta_terminos: false }, 400]]) {
    db = escenario(); invitacionDirecta(db, { email: "marta@x.com" }); const antes = conteo(db);
    assert.equal((await procesarRegistroConInvitacion(deps(db), cuerpo(extra), AHORA)).status, status, JSON.stringify(extra));
    assert.deepEqual(conteo(db), antes);
  }
  for (const fila of [{ email: "marta@x.com", roles: ["chofer"] }, { dni: "20111222" }, { email: "001@x.com" }]) {
    db = escenario(); invitacionDirecta(db, fila); const antes = conteo(db);
    assert.equal((await procesarRegistroConInvitacion(deps(db), cuerpo(), AHORA)).status, 409, JSON.stringify(fila));
    assert.deepEqual(conteo(db), antes);
  }
  db = escenario();
  const inv2 = invitacionDirecta(db, { email: "marta@x.com" }); const antes = conteo(db);
  assert.equal((await procesarRegistroConInvitacion(deps(db, { consent: "falla" }), cuerpo(), AHORA)).status, 500);
  assert.deepEqual({ ...conteo(db), c: antes.c }, antes);
  assert.equal(inv2.estado, "pendiente");
});

// ═══════════════ Datos, política y documentación de la transportista ═══════════════
test("política de aceptación: solo el titular de una transportista; valores válidos", async () => {
  const db = escenario();
  assert.equal((await procesarEditarEmpresa(db, U.titularT, E.T, { politica_aceptacion: "despachante" })).status, 200);
  assert.equal(db.T.empresas.find((x) => x.id === E.T).politica_aceptacion, "despachante");
  assert.equal((await procesarEditarEmpresa(db, U.adminT, E.T, { politica_aceptacion: "chofer" })).status, 403);
  assert.equal((await procesarEditarEmpresa(db, U.titularT, E.T, { politica_aceptacion: "todos" })).status, 400);
  assert.equal((await procesarEditarEmpresa(db, U.titularD, E.D, { politica_aceptacion: "chofer" })).status, 400);
  assert.equal(db.T.empresas.find((x) => x.id === E.T).politica_aceptacion, "despachante");
});

test("documentación: la transportista usa SUS tipos (RUTA obligatorio con vencimiento); la dadora no puede cargar el RUTA", async () => {
  const db = escenario();
  const almacen = { crearUrlSubida: async () => ({ ok: true, url: "https://firmada", token: "t" }), existe: async () => true, crearUrlDescarga: async () => "https://descarga" };
  const s = await procesarSolicitarSubida({ db, almacen }, U.titularT, E.T, { tipo: "inscripcion_ruta", extension: "pdf" });
  assert.equal(s.status, 200);
  assert.match(s.body.ruta, new RegExp(`^${E.T}/inscripcion_ruta/`));
  assert.equal((await procesarSolicitarSubida({ db, almacen }, U.titularD, E.D, { tipo: "inscripcion_ruta", extension: "pdf" })).status, 400);
  const sinVence = await procesarConfirmarDocumento({ db, almacen }, U.titularT, E.T, { tipo: "inscripcion_ruta", ruta: s.body.ruta });
  assert.equal(sinVence.status, 400);
  const ok = await procesarConfirmarDocumento({ db, almacen }, U.titularT, E.T, { tipo: "inscripcion_ruta", ruta: s.body.ruta, vencimiento: "2027-06-30" });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.tipos.inscripcion_ruta.obligatorio);
  assert.equal((await procesarSolicitarSubida({ db, almacen }, U.choferA, E.T, { tipo: "inscripcion_ruta", extension: "pdf" })).status, 403, "un chofer no gestiona documentación");
});

test("admin: aprobar una transportista exige CUIT y RUTA aprobados y VIGENTES", async () => {
  assert.deepEqual(DOCS_OBLIGATORIOS.transportista.sort(), ["constancia_cuit", "inscripcion_ruta"]);
  const db = escenario();
  db.T.documentacion_empresa.push({ empresa_id: E.T, tipo: "constancia_cuit", estado_validacion: "aprobado", vencimiento: null });
  let r = await procesarVerificarEmpresa(db, U.admin, E.T, { accion: "aprobar" }, AHORA);
  assert.equal(r.status, 409); assert.match(r.body.error, /inscripcion_ruta/);
  db.T.documentacion_empresa.push({ empresa_id: E.T, tipo: "inscripcion_ruta", estado_validacion: "aprobado", vencimiento: "2026-01-01" });
  r = await procesarVerificarEmpresa(db, U.admin, E.T, { accion: "aprobar" }, AHORA);
  assert.equal(r.status, 409, "RUTA vencido");
  db.T.documentacion_empresa.at(-1).vencimiento = "2027-01-01";
  r = await procesarVerificarEmpresa(db, U.admin, E.T, { accion: "aprobar" }, AHORA);
  assert.equal(r.status, 200);
  assert.equal((await autorizarEmpresa(db, U.choferA, E.T, "conducir")).ok, true, "aprobada: el chofer ya tiene el permiso de conducir");
});

// ═══════════════ Estáticos: rutas, compatibilidad y alcance de la fase ═══════════════
function archivos(dir, out = []) {
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) archivos(p, out); else out.push(p); }
  return out;
}
const rel = (p) => relative(RAIZ, p).split(sep).join("/");
const RUTAS_FASE4 = archivos(join(RAIZ, "app/api/empresas")).filter((p) =>
  /(registro-transportista|empresas\/transportista|miembros|invitaciones)/.test(rel(p)) && p.endsWith("route.ts"));
const PUBLICAS_FASE4 = /(registro-transportista|invitaciones\/ver|invitaciones\/registro)\/route\.ts$/;

test("rutas de la fase 4: interruptor de TRANSPORTISTAS (off y dadora → 404), sesión firmada salvo las públicas, sin x-user-id", () => {
  assert.equal(RUTAS_FASE4.length, 10);
  for (const p of RUTAS_FASE4) {
    const src = readFileSync(p, "utf8"); const r = rel(p);
    assert.match(src, /moduloTransportistaApagado\(\)/, r);
    assert.doesNotMatch(src, /\bmoduloApagado\(\)/, `${r}: no debe abrirse con el modo dadora`);
    assert.doesNotMatch(src, /x-user-id/, r);
    if (PUBLICAS_FASE4.test(r)) { assert.doesNotMatch(src, /sesionOResponder/, r); continue; }
    for (const metodo of src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\([^)]*\)\s*\{([\s\S]*?)\n\}/g)) {
      const cuerpo = metodo[2];
      assert.ok(cuerpo.indexOf("sesionOResponder(req)") > -1 && cuerpo.indexOf("sesionOResponder(req)") < cuerpo.indexOf("ejecutar("), `${r} ${metodo[1]}`);
    }
  }
});

test("compatibilidad: login y guarda de rutas conservan cliente/chofer/admin y solo AGREGAN la cuenta `empresa`", () => {
  const login = readFileSync(join(RAIZ, "app/login/page.tsx"), "utf8");
  assert.match(login, /rol === "cliente"\)\s+router\.replace\("\/panel-cliente"\)/);
  assert.match(login, /rol === "chofer"\)\s+router\.replace\("\/panel-chofer"\)/);
  assert.match(login, /rol === "admin"\)\s+router\.replace\("\/admin"\)/);
  assert.match(login, /rol === "empresa"\) router\.replace\("\/empresa"\)/);
  const guarda = readFileSync(join(RAIZ, "app/hooks/useProtegerRuta.ts"), "utf8");
  assert.match(guarda, /admin: "\/admin",\s+chofer: "\/panel-chofer",\s+cliente: "\/panel-cliente",\s+empresa: "\/empresa"/);
  // El login (API) solo suma el bloqueo de la cuenta `empresa` suspendida/rechazada (pre-fase 5); nada más la menciona.
  const loginApi = readFileSync(join(RAIZ, "app/api/auth/login/route.ts"), "utf8");
  const bloqueEmpresa = /\/\/ Cuenta de empresa[^\n]*\n\s*if \(usuario\.rol === "empresa"\) \{[\s\S]*?status: 403 \}\s*\);\s*\}\s*\}/;
  assert.match(loginApi, bloqueEmpresa);
  assert.doesNotMatch(loginApi.replace(bloqueEmpresa, ""), /empresa/);
});

test("compatibilidad: el chofer independiente no cambia (panel solo suma una tarjeta; rutas de viajes intactas)", () => {
  const panel = readFileSync(join(RAIZ, "app/panel-chofer/page.tsx"), "utf8");
  assert.equal((panel.match(/TarjetaEmpresasChofer/g) ?? []).length, 4, "import (nombre y ruta) y dos usos");
  assert.doesNotMatch(panel, /lib\/empresas|\/api\/empresas/);
  for (const r of ["cargas/aceptar", "cargas/activa", "cargas/estado", "cargas/disponibles", "cargas/gps", "chofer/vehiculos", "chofer/documentacion", "usuarios/registro-chofer-usuario"]) {
    assert.doesNotMatch(readFileSync(join(RAIZ, `app/api/${r}/route.ts`), "utf8"), /empresa/i, r);
  }
});

test("alcance: la fase 4 no crea vehículos ni viajes de empresa ni contextos de conducción (solo los cierra al perder el permiso)", () => {
  const fuentes = [...RUTAS_FASE4, join(AQUI, "registroTransportista.ts"), join(AQUI, "miembrosEmpresa.ts")].map((p) => readFileSync(p, "utf8")).join("\n");
  assert.doesNotMatch(fuentes, /from\("vehiculos"\)|"vehiculos"/);
  assert.doesNotMatch(fuentes, /from\("cargas"\)|(insert|update)\("cargas"/);
  assert.doesNotMatch(fuentes, /(insert|upsert)\([^)]*\)[^;]*chofer_contexto|from\("chofer_contexto"\)\.(insert|upsert)/);
  assert.doesNotMatch(fuentes, /insert\("flota_habilitaciones"|insert\("viaje_asignaciones"|billetera_empresa/);
  assert.doesNotMatch(fuentes, /procesarCambioContexto|"despachar"/);
});
