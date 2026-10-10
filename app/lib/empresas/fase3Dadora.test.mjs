import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { procesarRegistroDadora, procesarConvertirEnEmpresa } from "./registroDadora.ts";
import {
  procesarVerEmpresa, procesarEditarEmpresa, procesarCrearDeposito, procesarEditarDeposito, procesarListarDepositos,
  procesarSolicitarSubida, procesarConfirmarDocumento, procesarListarDocumentos, MAX_DEPOSITOS,
} from "./gestionDadora.ts";
import { procesarListarEmpresasAdmin, procesarVerificarEmpresa, procesarValidarDocumentoAdmin, procesarDetalleEmpresaAdmin } from "./adminEmpresas.ts";
import { modoModuloEmpresas, dadoraHabilitada, transportistaHabilitada } from "./modulo.ts";
import { procesarPublicacion } from "../publicarCargaServidor.ts";
import { interpretarRutaPublicacion } from "../geo/rutaPublicacion.ts";
import { crearDb } from "./dbFalsa.testutil.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../../..");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = { particular: uid(1), titularD: uid(2), adminD: uid(3), titularOtra: uid(4), chofer: uid(5), admin: uid(6), eliminado: uid(7) };
const E = { D: uid(101), OTRA: uid(102), T: uid(103) };
const CUIT_OK = "30500010912";
const CUIT_OK_2 = "33693450239";

function escenario(opciones = {}) {
  const usuario = (id, rol, extra = {}) => ({ id, rol, eliminado: false, estado_aprobacion: rol === "chofer" ? "aprobado" : null, email: `${id.slice(-3)}@x.com`, ...extra });
  return crearDb({
    usuarios: [usuario(U.particular, "cliente"), usuario(U.titularD, "cliente"), usuario(U.adminD, "cliente"), usuario(U.titularOtra, "cliente"),
      usuario(U.chofer, "chofer"), usuario(U.admin, "admin"), usuario(U.eliminado, "cliente", { eliminado: true })],
    empresas: [
      { id: E.D, tipo: "dadora", cuit: CUIT_OK, razon_social: "Dadora SA", estado_verificacion: "pendiente", politica_aceptacion: "ambos" },
      { id: E.OTRA, tipo: "dadora", cuit: CUIT_OK_2, razon_social: "Otra SA", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
      { id: E.T, tipo: "transportista", cuit: CUIT_OK, razon_social: "Transp SA", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
    ],
    empresa_miembros: [
      { id: "m1", empresa_id: E.D, usuario_id: U.titularD, roles: ["titular"], estado: "activo" },
      { id: "m2", empresa_id: E.D, usuario_id: U.adminD, roles: ["administrador"], estado: "activo" },
      { id: "m3", empresa_id: E.OTRA, usuario_id: U.titularOtra, roles: ["titular"], estado: "activo" },
    ],
    empresa_depositos: [
      { id: uid(201), empresa_id: E.D, nombre: "Central", direccion: "Ruta 9 km 300", activo: true },
      { id: uid(202), empresa_id: E.OTRA, nombre: "Ajeno", direccion: "Calle ajena 1", activo: true },
    ],
    documentacion_empresa: [],
    configuracion_plataforma: [{ id: 1, comision_cliente_bp: 750, comision_chofer_bp: 750 }],
    cargas: [],
    consentimientos: [],
  }, { unicos: { usuarios: [["email"]], empresas: [["cuit", "tipo"]] }, ...opciones });
}
const deps = (db, { consent = null } = {}) => ({
  db, hashPassword: async (p) => `$2b$10$hash-de-${p.length}`,
  registrarConsentimiento: async (id) => { db.T.consentimientos.push(id); return consent; },
});
const altaValida = (extra = {}) => ({
  cuit: "30-71234567-1", razon_social: "Nueva Logística SRL", contacto_nombre: "Ana Pérez", telefono: "+54 11 5555 0000",
  email: "Ana@Nueva.com", password: "clave-segura-1", direccion_fiscal: "Av. Siempre Viva 123", deposito_direccion: "Parque industrial 5",
  acepta_terminos: true, ...extra,
});

// 30-71234567-? → dígito verificador real para el CUIT de prueba de altas
import { digitoVerificadorCuit } from "./cuit.ts";
const CUIT_ALTA = `3071234567${digitoVerificadorCuit("3071234567")}`;
const alta = (extra = {}) => altaValida({ cuit: CUIT_ALTA, ...extra });

// ═══════════════ Interruptor del módulo ═══════════════
test("módulo: apagado por defecto; solo 'dadora' o 'completo' lo encienden (falla cerrada)", () => {
  assert.equal(modoModuloEmpresas({}), "off");
  for (const v of ["", "on", "true", "1", "DADORAS", "completa"]) assert.equal(modoModuloEmpresas({ TILA_MODULO_EMPRESAS: v }), "off", v);
  assert.equal(dadoraHabilitada({ TILA_MODULO_EMPRESAS: " Dadora " }), true);
  assert.equal(transportistaHabilitada({ TILA_MODULO_EMPRESAS: "dadora" }), false);
  assert.equal(transportistaHabilitada({ TILA_MODULO_EMPRESAS: "completo" }), true);
});

// ═══════════════ Registro de empresa dadora ═══════════════
test("registro: crea cuenta de dador, empresa pendiente, titular, depósito y consentimiento; nunca guarda la contraseña en claro", async () => {
  const db = escenario();
  const r = await procesarRegistroDadora(deps(db), alta());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const u = db.T.usuarios.find((x) => x.id === r.usuarioId);
  assert.equal(u.rol, "cliente"); assert.equal(u.email, "ana@nueva.com"); assert.match(u.password, /^\$2b\$/);
  assert.notEqual(u.password, "clave-segura-1");
  const e = db.T.empresas.find((x) => x.cuit === CUIT_ALTA);
  assert.equal(e.tipo, "dadora"); assert.equal(e.estado_verificacion ?? "pendiente", "pendiente"); assert.equal(e.creada_por, r.usuarioId);
  assert.deepEqual(db.T.empresa_miembros.find((m) => m.usuario_id === r.usuarioId).roles, ["titular"]);
  assert.equal(db.T.empresa_depositos.find((d) => d.empresa_id === e.id).direccion, "Parque industrial 5");
  assert.deepEqual(db.T.consentimientos, [r.usuarioId]);
  assert.doesNotMatch(JSON.stringify(r.body), /password|hash/);
});
test("registro: el navegador no puede elegir rol, estado ni ids (campos desconocidos → 400, nada creado)", async () => {
  for (const extra of [{ rol: "admin" }, { estado_verificacion: "aprobada" }, { usuario_id: U.admin }, { empresa_id: E.D }, { tipo: "transportista" }]) {
    const db = escenario();
    const r = await procesarRegistroDadora(deps(db), alta(extra));
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(db.T.usuarios.length, 7); assert.equal(db.T.empresas.length, 3);
  }
});
test("registro: validaciones (CUIT, contraseña, términos, email, campos obligatorios)", async () => {
  const casos = [
    [{ cuit: "30712345670" }, /dígito verificador/], [{ cuit: "123" }, /11 dígitos/], [{ password: "corta" }, /al menos 8/],
    [{ acepta_terminos: false }, /aceptar/], [{ email: "no-es-email" }, /email/], [{ razon_social: " " }, /razón social/],
    [{ deposito_direccion: "" }, /depósito/], [{ direccion_fiscal: "" }, /dirección fiscal/], [{ telefono: "" }, /teléfono/],
  ];
  for (const [extra, re] of casos) {
    const r = await procesarRegistroDadora(deps(escenario()), alta(extra));
    assert.equal(r.status, 400, JSON.stringify(extra)); assert.match(r.body.error, re);
  }
});
test("registro: email ya usado o CUIT dador ya registrado → 409; el mismo CUIT como transportista NO impide registrarse como dadora", async () => {
  const db = escenario();
  assert.equal((await procesarRegistroDadora(deps(db), alta({ email: "002@x.com" }))).status, 409);
  assert.equal((await procesarRegistroDadora(deps(db), alta({ cuit: CUIT_OK_2 }))).status, 409);
  const r = await procesarRegistroDadora(deps(db), alta({ cuit: CUIT_OK })); // CUIT_OK ya es dadora E.D → 409
  assert.equal(r.status, 409);
  const db2 = escenario();
  db2.T.empresas = db2.T.empresas.filter((x) => x.id !== E.D); // queda solo la transportista con CUIT_OK
  assert.equal((await procesarRegistroDadora(deps(db2), alta({ cuit: CUIT_OK }))).status, 201);
});
test("registro: si un paso falla se compensa y no queda nada a medias (empresa, pertenencia, depósito, consentimiento)", async () => {
  for (const falla of ["empresas:insert", "empresa_miembros:insert", "empresa_depositos:insert"]) {
    const db = escenario({ fallarEn: new Set([falla]) });
    const r = await procesarRegistroDadora(deps(db), alta());
    assert.equal(r.status, 500, falla);
    assert.equal(db.T.usuarios.length, 7, `${falla}: el usuario creado se borró`);
    assert.equal(db.T.empresas.length, 3, falla); assert.equal(db.T.empresa_miembros.length, 3, falla);
  }
  const db = escenario();
  const r = await procesarRegistroDadora(deps(db, { consent: "falló" }), alta());
  assert.equal(r.status, 500);
  assert.equal(db.T.usuarios.length, 7); assert.equal(db.T.empresas.length, 3); assert.equal(db.T.empresa_depositos.length, 2);
});
test("registro: carrera por el mismo CUIT (la base rechaza con 23505) → 409 y se borra el usuario recién creado", async () => {
  const db = escenario();
  const original = db.from;
  let chequeoSalteado = false;
  const db2 = { ...db, from: (t) => {
    const q = original(t);
    if (t === "empresas" && !chequeoSalteado) { q.maybeSingle = function () { chequeoSalteado = true; return { then: (a) => Promise.resolve({ data: null, error: null }).then(a) }; }; }
    return q;
  } };
  const r = await procesarRegistroDadora(deps(db2), alta({ cuit: CUIT_OK }));
  assert.equal(r.status, 409); assert.equal(db.T.usuarios.length, 7);
});

// ═══════════════ Convertir una cuenta particular ═══════════════
const datosEmpresa = (extra = {}) => ({ cuit: CUIT_ALTA, razon_social: "Mi Pyme SRL", contacto_nombre: "Yo", telefono: "1144445555", direccion_fiscal: "Calle 1", deposito_direccion: "Galpón 2", ...extra });
test("convertir: el particular de la sesión registra su empresa y queda como titular (conserva su cuenta)", async () => {
  const db = escenario();
  const r = await procesarConvertirEnEmpresa(db, U.particular, datosEmpresa());
  assert.equal(r.status, 201);
  const e = db.T.empresas.find((x) => x.cuit === CUIT_ALTA && x.tipo === "dadora");
  assert.ok(db.T.empresa_miembros.some((m) => m.empresa_id === e.id && m.usuario_id === U.particular && m.roles.includes("titular")));
  assert.equal(db.T.usuarios.length, 7, "no se creó otra cuenta");
});
test("convertir: sin sesión 401; chofer 403; ya titular de una dadora 409; campos ajenos 400", async () => {
  assert.equal((await procesarConvertirEnEmpresa(escenario(), null, datosEmpresa())).status, 401);
  assert.equal((await procesarConvertirEnEmpresa(escenario(), U.chofer, datosEmpresa())).status, 403);
  assert.equal((await procesarConvertirEnEmpresa(escenario(), U.titularD, datosEmpresa())).status, 409);
  assert.equal((await procesarConvertirEnEmpresa(escenario(), U.particular, datosEmpresa({ usuario_id: U.titularD }))).status, 400);
});

// ═══════════════ Gestión: aislamiento y permisos ═══════════════
test("ver: miembro ve su empresa y SOLO sus depósitos; un no miembro recibe 404", async () => {
  const db = escenario();
  const r = await procesarVerEmpresa(db, U.titularD, E.D);
  assert.equal(r.status, 200); assert.deepEqual(r.body.depositos.map((d) => d.nombre), ["Central"]);
  for (const u of [U.titularOtra, U.particular, U.chofer]) assert.equal((await procesarVerEmpresa(db, u, E.D)).status, 404, u);
});
test("editar: lista blanca; CUIT y estado no se tocan; cambiar la razón social de una empresa aprobada la vuelve a pendiente", async () => {
  const db = escenario();
  assert.equal((await procesarEditarEmpresa(db, U.titularD, E.D, { cuit: CUIT_OK_2 })).status, 400);
  assert.equal((await procesarEditarEmpresa(db, U.titularD, E.D, { estado_verificacion: "aprobada" })).status, 400);
  assert.equal((await procesarEditarEmpresa(db, U.titularD, E.D, { empresa_id: E.OTRA, contacto_nombre: "x" })).status, 400);
  const ok = await procesarEditarEmpresa(db, U.adminD, E.D, { contacto_nombre: "Nuevo responsable" });
  assert.equal(ok.status, 200); assert.equal(db.T.empresas.find((x) => x.id === E.D).contacto_nombre, "Nuevo responsable");
  await procesarEditarEmpresa(db, U.titularOtra, E.OTRA, { razon_social: "Otra Renombrada SA" });
  const otra = db.T.empresas.find((x) => x.id === E.OTRA);
  assert.equal(otra.estado_verificacion, "pendiente"); assert.match(otra.motivo_verificacion, /razón social/);
  assert.equal((await procesarEditarEmpresa(db, U.titularOtra, E.D, { contacto_nombre: "intruso" })).status, 404);
  assert.equal(db.T.empresas.find((x) => x.id === E.D).contacto_nombre, "Nuevo responsable");
});
test("depósitos: alta forzada a la empresa propia; no se edita ni desactiva un depósito ajeno; límite de cantidad", async () => {
  const db = escenario();
  const r = await procesarCrearDeposito(db, U.titularD, E.D, { nombre: "Norte", direccion: "Calle Norte 10" });
  assert.equal(r.status, 201); assert.equal(db.T.empresa_depositos.at(-1).empresa_id, E.D);
  assert.equal((await procesarCrearDeposito(db, U.titularD, E.D, { nombre: "X", direccion: "Calle X 1", empresa_id: E.OTRA })).status, 400);
  const ajeno = await procesarEditarDeposito(db, U.titularD, E.D, uid(202), { activo: false });
  assert.equal(ajeno.status, 404); assert.equal(db.T.empresa_depositos.find((d) => d.id === uid(202)).activo, true);
  assert.equal((await procesarEditarDeposito(db, U.titularD, E.D, uid(201), { activo: false })).status, 200);
  assert.deepEqual((await procesarListarDepositos(db, U.titularD, E.D)).body.depositos.map((d) => d.nombre), ["Norte"]);
  for (let i = 0; i < MAX_DEPOSITOS; i++) db.T.empresa_depositos.push({ id: `x${i}`, empresa_id: E.D, nombre: `d${i}`, direccion: "dir 123", activo: true });
  assert.equal((await procesarCrearDeposito(db, U.titularD, E.D, { nombre: "Uno más", direccion: "Calle 99" })).status, 400);
});

// ═══════════════ Documentación (bucket privado) ═══════════════
function almacenFalso() {
  const subidos = new Set();
  return {
    subidos,
    async crearUrlSubida(ruta) { return { ok: true, url: `https://firmada.invalid/subir/${ruta}`, token: "tok" }; },
    async existe(ruta) { return subidos.has(ruta); },
    async crearUrlDescarga(ruta, s) { return `https://firmada.invalid/bajar/${ruta}?exp=${s}`; },
  };
}
test("documentos: la ruta la arma el servidor (carpeta de la empresa + nombre aleatorio); tipos y formatos validados", async () => {
  const db = escenario(); const almacen = almacenFalso();
  const r = await procesarSolicitarSubida({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", extension: "PDF" });
  assert.equal(r.status, 200);
  assert.match(r.body.ruta, new RegExp(`^${E.D}/constancia_cuit/[0-9a-f-]{36}\\.pdf$`));
  assert.equal((await procesarSolicitarSubida({ db, almacen }, U.titularD, E.D, { tipo: "otro", extension: "pdf" })).status, 400);
  assert.equal((await procesarSolicitarSubida({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", extension: "exe" })).status, 400);
  assert.equal((await procesarSolicitarSubida({ db, almacen }, U.titularOtra, E.D, { tipo: "constancia_cuit", extension: "pdf" })).status, 404);
});
test("documentos: no se puede confirmar un archivo de OTRA empresa ni uno que no se subió; al confirmar queda pendiente", async () => {
  const db = escenario(); const almacen = almacenFalso();
  const s = await procesarSolicitarSubida({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", extension: "pdf" });
  assert.equal((await procesarConfirmarDocumento({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", ruta: s.body.ruta })).status, 400, "todavía no se subió");
  const rutaAjena = `${E.OTRA}/constancia_cuit/${uid(999)}.pdf`;
  almacen.subidos.add(rutaAjena);
  assert.equal((await procesarConfirmarDocumento({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", ruta: rutaAjena })).status, 400);
  almacen.subidos.add(s.body.ruta);
  const ok = await procesarConfirmarDocumento({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", ruta: s.body.ruta });
  assert.equal(ok.status, 200);
  const doc = db.T.documentacion_empresa[0];
  assert.equal(doc.empresa_id, E.D); assert.equal(doc.estado_validacion, "pendiente");
  assert.match(ok.body.documentos[0].url, /^https:\/\/firmada\.invalid\/bajar\//);
  assert.ok(!("ruta_archivo" in ok.body.documentos[0]), "no se expone la ruta interna");
  assert.equal((await procesarConfirmarDocumento({ db, almacen }, U.titularD, E.D, { tipo: "poder_representante", ruta: s.body.ruta.replace("constancia_cuit", "poder_representante") })).status, 400, "requiere vencimiento");
});
test("documentos: re-subir un documento rechazado lo vuelve a pendiente; un miembro de otra empresa no lista nada ajeno", async () => {
  const db = escenario(); const almacen = almacenFalso();
  db.T.documentacion_empresa.push({ id: "d1", empresa_id: E.D, tipo: "constancia_cuit", ruta_archivo: `${E.D}/constancia_cuit/${uid(1)}.pdf`, estado_validacion: "rechazado", motivo_rechazo: "ilegible" });
  const ruta = `${E.D}/constancia_cuit/${uid(2)}.pdf`; almacen.subidos.add(ruta);
  await procesarConfirmarDocumento({ db, almacen }, U.titularD, E.D, { tipo: "constancia_cuit", ruta });
  assert.equal(db.T.documentacion_empresa.length, 1);
  assert.equal(db.T.documentacion_empresa[0].estado_validacion, "pendiente"); assert.equal(db.T.documentacion_empresa[0].motivo_rechazo, null);
  assert.equal((await procesarListarDocumentos({ db, almacen }, U.titularOtra, E.D)).status, 404);
});

// ═══════════════ Verificación administrativa ═══════════════
test("admin: sin sesión 401; un usuario que no es admin 403 (aunque sea titular de una empresa)", async () => {
  const db = escenario();
  assert.equal((await procesarListarEmpresasAdmin(db, null, {})).status, 401);
  for (const u of [U.titularD, U.chofer, U.particular]) assert.equal((await procesarVerificarEmpresa(db, u, E.D, { accion: "aprobar" })).status, 403, u);
});
test("admin: aprobar exige la documentación obligatoria aprobada; rechazar y suspender exigen motivo; transiciones válidas", async () => {
  const db = escenario();
  const sinDoc = await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "aprobar" });
  assert.equal(sinDoc.status, 409); assert.match(sinDoc.body.error, /constancia_cuit/);
  db.T.documentacion_empresa.push({ id: "d1", empresa_id: E.D, tipo: "constancia_cuit", ruta_archivo: "x", estado_validacion: "pendiente" });
  assert.equal((await procesarValidarDocumentoAdmin(db, U.admin, E.D, { tipo: "constancia_cuit", estado: "rechazado" })).status, 400, "rechazo sin motivo");
  assert.equal((await procesarValidarDocumentoAdmin(db, U.admin, E.D, { tipo: "constancia_cuit", estado: "aprobado" })).status, 200);
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "aprobar" })).status, 200);
  const e = db.T.empresas.find((x) => x.id === E.D);
  assert.equal(e.estado_verificacion, "aprobada"); assert.equal(e.verificada_por, U.admin);
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "suspender" })).status, 400, "sin motivo");
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "suspender", motivo: "Denuncia en revisión" })).status, 200);
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "aprobar" })).status, 409, "no se aprueba una suspendida");
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "reactivar" })).status, 200);
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "borrar" })).status, 400);
  assert.equal((await procesarVerificarEmpresa(db, U.admin, E.D, { accion: "aprobar", estado_verificacion: "aprobada" })).status, 400);
});
test("admin: si otro admin cambió el estado en el medio, no se pisa (409)", async () => {
  const db = escenario();
  const original = db.from;
  const db2 = { ...db, from: (t) => {
    const q = original(t);
    if (t === "empresas") { const upd = q.update.bind(q); q.update = (v) => { db.T.empresas.find((x) => x.id === E.OTRA).estado_verificacion = "suspendida"; return upd(v); }; }
    return q;
  } };
  const r = await procesarVerificarEmpresa(db2, U.admin, E.OTRA, { accion: "rechazar", motivo: "datos falsos" });
  assert.equal(r.status, 409);
});
test("admin: detalle con documentos firmados (sin ruta interna) y lista filtrada", async () => {
  const db = escenario();
  db.T.documentacion_empresa.push({ id: "d1", empresa_id: E.D, tipo: "constancia_cuit", ruta_archivo: `${E.D}/c/x.pdf`, estado_validacion: "pendiente" });
  const d = await procesarDetalleEmpresaAdmin({ db, almacen: almacenFalso() }, U.admin, E.D);
  assert.equal(d.status, 200); assert.match(d.body.documentos[0].url, /firmada/); assert.equal(d.body.documentos[0].ruta_archivo, undefined);
  const l = await procesarListarEmpresasAdmin(db, U.admin, { estado: "pendiente" });
  assert.deepEqual(l.body.empresas.map((x) => x.id), [E.D]);
  assert.equal((await procesarListarEmpresasAdmin(db, U.admin, { estado: "cualquiera" })).status, 400);
});

// ═══════════════ Publicación: compatibilidad y empresa ═══════════════
const P = { Rosario: { lat: -32.9468, lng: -60.6393, placeId: "PID_R" }, "Córdoba": { lat: -31.4201, lng: -64.1888, placeId: "PID_C" } };
const obtenerRuta = async (direcciones) => interpretarRutaPublicacion({
  status: "OK", geocoded_waypoints: direcciones.map((d) => ({ geocoder_status: "OK", place_id: P[d].placeId })),
  routes: [{ legs: [{ distance: { value: 399_400 }, start_location: P.Rosario, end_location: P["Córdoba"] }] }],
}, direcciones.length);
const bodyCarga = (extra = {}) => ({ origen: "Rosario", destino: "Córdoba", tipo_vehiculo: "Furgón", tipo_carroceria: "Furgón", categoria_legal: "N1", peso: "500 kg", tipo_carga: "Carga común", detalles: "", km_estimados: 400, paradas_intermedias: [], ...extra });
const publicar = (db, userId, body, empresa) => procesarPublicacion({ db, obtenerRuta, ahora: () => new Date("2026-10-10T12:00:00Z"), ...(empresa ? { empresa } : {}) }, userId, body);
const TABLAS_EMPRESA = new Set(["empresas", "empresa_miembros", "empresa_depositos", "documentacion_empresa"]);

test("publicar SIN empresa_id: idéntico a hoy (sin columna nueva y sin consultar tablas de empresa), con o sin módulo", async () => {
  for (const empresa of [undefined, { habilitado: false, userIdSesion: null }, { habilitado: true, userIdSesion: U.titularD }]) {
    const db = escenario();
    const r = await publicar(db, U.titularD, bodyCarga(), empresa);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!("empresa_cliente_id" in db.T.cargas[0]), "la publicación particular no envía la columna nueva");
    assert.ok(!db.log.some((q) => TABLAS_EMPRESA.has(q.tabla)), "no se tocó ninguna tabla del módulo");
  }
});
test("publicar como empresa: módulo apagado → 400; solo x-user-id (sin sesión firmada) o sesión de OTRO usuario → 401; nada creado ni Google consultado", async () => {
  const casos = [[{ habilitado: false, userIdSesion: U.titularD }, 400], [{ habilitado: true, userIdSesion: null }, 401], [{ habilitado: true, userIdSesion: U.adminD }, 401], [undefined, 400]];
  for (const [empresa, status] of casos) {
    const db = escenario();
    let llamadasGoogle = 0;
    const r = await procesarPublicacion({ db, obtenerRuta: async (d) => { llamadasGoogle++; return obtenerRuta(d); }, ...(empresa ? { empresa } : {}) }, U.titularD, bodyCarga({ empresa_id: E.D }));
    assert.equal(r.status, status, JSON.stringify(empresa));
    assert.equal(db.T.cargas.length, 0); assert.equal(llamadasGoogle, 0);
  }
});
test("publicar como empresa: empresa ajena o sin permiso → rechazo (404/403) sin crear nada; empresa propia → empresa_cliente_id del SERVIDOR", async () => {
  const sesion = (u) => ({ habilitado: true, userIdSesion: u });
  let db = escenario();
  assert.equal((await publicar(db, U.titularD, bodyCarga({ empresa_id: E.OTRA }), sesion(U.titularD))).status, 404);
  assert.equal((await publicar(db, U.titularD, bodyCarga({ empresa_id: E.T }), sesion(U.titularD))).status, 404, "transportista ajena");
  assert.equal((await publicar(db, U.titularD, bodyCarga({ empresa_id: "no-uuid" }), sesion(U.titularD))).status, 404);
  assert.equal(db.T.cargas.length, 0);
  db = escenario();
  const r = await publicar(db, U.adminD, bodyCarga({ empresa_id: E.D }), sesion(U.adminD));
  assert.equal(r.status, 200);
  assert.equal(db.T.cargas[0].empresa_cliente_id, E.D); assert.equal(db.T.cargas[0].cliente_id, U.adminD);
  db = escenario();
  db.T.empresas.find((x) => x.id === E.D).estado_verificacion = "rechazada";
  assert.equal((await publicar(db, U.titularD, bodyCarga({ empresa_id: E.D }), sesion(U.titularD))).status, 403);
});

// ═══════════════ Estáticos: rutas nuevas y compatibilidad ═══════════════
function archivos(dir, out = []) {
  for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) archivos(p, out); else out.push(p); }
  return out;
}
const rel = (p) => relative(RAIZ, p).split(sep).join("/");
const RUTAS_NUEVAS = [...archivos(join(RAIZ, "app/api/empresas")), ...archivos(join(RAIZ, "app/api/admin/empresas"))].filter((p) => p.endsWith("route.ts"));

test("rutas nuevas: TODAS respetan el interruptor y, salvo el registro público y el estado del módulo, exigen sesión firmada", () => {
  assert.ok(RUTAS_NUEVAS.length >= 12);
  for (const p of RUTAS_NUEVAS) {
    const src = readFileSync(p, "utf8");
    const r = rel(p);
    assert.doesNotMatch(src, /x-user-id/, r);
    if (r.endsWith("empresas/modulo/route.ts")) continue;
    // Interruptor general (dadora) o el de transportistas (fase 4, solo con TILA_MODULO_EMPRESAS=completo).
    assert.match(src, /(moduloApagado|moduloTransportistaApagado)\(\)/, `${r}: interruptor`);
    // Rutas públicas: altas (crean la cuenta) y la vista/alta con el token de una invitación.
    if (/(registro-dadora|registro-transportista|invitaciones\/ver|invitaciones\/registro)\/route\.ts$/.test(r)) continue;
    for (const metodo of src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\([^)]*\)\s*\{([\s\S]*?)\n\}/g)) {
      const cuerpo = metodo[2];
      assert.ok(cuerpo.indexOf("sesionOResponder(req)") > -1 && cuerpo.indexOf("sesionOResponder(req)") < cuerpo.indexOf("ejecutar("), `${r} ${metodo[1]}: sesión antes de procesar`);
    }
  }
});
test("compatibilidad: el registro de particular y su API no cambiaron respecto de main (archivos intactos)", () => {
  const api = readFileSync(join(RAIZ, "app/api/usuarios/registro-cliente/route.ts"), "utf8");
  assert.match(api, /rol:\s+"cliente",\s+\/\/ siempre forzado server-side/);
  assert.match(readFileSync(join(RAIZ, "app/registro-cliente/page.tsx"), "utf8"), /\/api\/usuarios\/registro-cliente/);
  assert.doesNotMatch(api + readFileSync(join(RAIZ, "app/registro-cliente/page.tsx"), "utf8"), /empresa/i);
});
test("no se habilitan vehículos empresariales ni operaciones de transporte en esta fase", () => {
  const fuentes = [...RUTAS_NUEVAS, ...archivos(AQUI).filter((p) => /(registroDadora|gestionDadora|adminEmpresas)\.ts$/.test(p))].map((p) => readFileSync(p, "utf8")).join("\n");
  assert.doesNotMatch(fuentes, /from\("vehiculos"\)|"vehiculos"|flota_habilitaciones|chofer_contexto|procesarCambioContexto|despachar/);
});
