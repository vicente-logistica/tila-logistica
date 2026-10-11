/**
 * Auditoría 2026-10-11 (post 557b36e): incidencias y reasignación supervisada, cambio manual de estado del admin, borrado
 * de viajes, webhook de pago y cobertura del bloqueo inmediato en TODAS las rutas autenticadas.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { procesarLiberarViaje, procesarReasignarIncidencia, ESTADO_INCIDENCIA, ESTADO_REANUDACION } from "./liberarViaje.ts";
import { procesarCambioEstadoAdmin, motivoNoEliminable } from "./estadoViajeAdmin.ts";
import { camposPagoAprobado } from "./pagoAprobado.ts";
import { motivoChatCuenta } from "./chatCuenta.ts";
import { autorizarAdmin } from "./adminComisiones.ts";
import { crearDb } from "./empresas/dbFalsa.testutil.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AHORA = new Date("2026-10-11T12:00:00Z");

const ADMIN = uid(1), A = uid(2), B = uid(3), SUSP = uid(4), BLOQ = uid(5), PEND = uid(6), CLIENTE = uid(7), ADMIN_BLOQ = uid(8);

function base() {
  return crearDb({
    usuarios: [
      { id: ADMIN, rol: "admin", eliminado: false, estado_aprobacion: "aprobado" },
      { id: ADMIN_BLOQ, rol: "admin", eliminado: false, estado_aprobacion: "bloqueado" },
      { id: A, rol: "chofer", eliminado: false, estado_aprobacion: "bloqueado" },
      { id: B, rol: "chofer", eliminado: false, estado_aprobacion: "aprobado" },
      { id: SUSP, rol: "chofer", eliminado: false, estado_aprobacion: "suspendido" },
      { id: BLOQ, rol: "chofer", eliminado: false, estado_aprobacion: "bloqueado" },
      { id: PEND, rol: "chofer", eliminado: false, estado_aprobacion: "pendiente" },
      { id: CLIENTE, rol: "cliente", eliminado: false, estado_aprobacion: "pendiente" },
    ],
    cargas: [
      { id: 1, cliente_id: CLIENTE, chofer_id: A, estado: "En ruta", pago_estado: "pagado", hora_aceptacion: "2026-10-10T08:00:00Z",
        hora_inicio: "2026-10-10T09:00:00Z", lat: -34.6, lng: -58.4, tracking: true },
      { id: 2, cliente_id: CLIENTE, chofer_id: A, estado: ESTADO_INCIDENCIA, pago_estado: "pagado", hora_aceptacion: "2026-10-10T08:00:00Z",
        hora_inicio: "2026-10-10T09:00:00Z" },
      { id: 3, cliente_id: CLIENTE, chofer_id: B, estado: "En camino", pago_estado: "pagado" },
      { id: 4, cliente_id: CLIENTE, chofer_id: null, estado: "pendiente", pago_estado: "pendiente_pago" },
      { id: 5, cliente_id: CLIENTE, chofer_id: B, estado: "Viaje finalizado", pago_estado: "pagado" },
    ],
    viaje_evidencias: [{ id: 91, carga_id: 1, chofer_id: A, evento: "carga" }],
    auditoria_operaciones: [],
  });
}

// ── Incidencia ───────────────────────────────────────────────────────────────────────────────────────────────────────

test("incidencia: la carga retirada queda con el chofer que la tiene, conserva horarios, GPS, evidencias y pago", async () => {
  const db = base();
  const r = await procesarLiberarViaje(db, ADMIN, { carga_id: 1, motivo: "fraude confirmado" }, "cookie", AHORA);
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.incidencia, r.body.estado_nuevo], [true, ESTADO_INCIDENCIA]);
  const c = db.T.cargas.find((x) => x.id === 1);
  assert.deepEqual([c.estado, c.chofer_id, c.tracking, c.pago_estado], [ESTADO_INCIDENCIA, A, false, "pagado"]);
  assert.deepEqual([c.hora_aceptacion, c.hora_inicio, c.lat, c.lng], ["2026-10-10T08:00:00Z", "2026-10-10T09:00:00Z", -34.6, -58.4]);
  assert.equal(db.T.viaje_evidencias.length, 1);
  const a = db.T.auditoria_operaciones.at(-1);
  assert.equal(a.accion, "abrir_incidencia");
  assert.deepEqual(a.detalle, { chofer_anterior: A, estado_anterior: "En ruta", pago_estado: "pagado", motivo: "fraude confirmado" });
  // una incidencia no se vuelve a "liberar" (no está en curso)
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: 1, motivo: "otra vez" })).status, 409);
});

test("incidencia: ninguna ruta la devuelve a disponibles (no hay 'pendiente' posible desde Incidencia)", () => {
  const lib = sinComentarios(leer("app/lib/liberarViaje.ts"));
  assert.doesNotMatch(lib, /forzar/);
  assert.match(lib, /yaRetirada\s*\n?\s*\? \{ estado: ESTADO_INCIDENCIA, tracking: false \}/);
  // la reasignación nunca escribe "pendiente" ni chofer_id null
  const reasignar = lib.slice(lib.indexOf("export async function procesarReasignarIncidencia"));
  assert.doesNotMatch(reasignar, /"pendiente"|chofer_id: null/);
});

// ── Reasignación supervisada ─────────────────────────────────────────────────────────────────────────────────────────

test("reasignar: solo admin operativo, con chofer y motivo, sobre una incidencia", async () => {
  const db = base();
  const p = (u, b) => procesarReasignarIncidencia(db, u, b, null, AHORA);
  assert.equal((await p(null, { carga_id: 2, chofer_id: B, motivo: "transbordo" })).status, 401);
  assert.equal((await p(B, { carga_id: 2, chofer_id: B, motivo: "transbordo" })).status, 403);
  assert.equal((await p(ADMIN_BLOQ, { carga_id: 2, chofer_id: B, motivo: "transbordo" })).status, 403);
  assert.equal((await p(ADMIN, { carga_id: 2, motivo: "transbordo" })).status, 400);
  assert.equal((await p(ADMIN, { carga_id: 2, chofer_id: B })).status, 400);
  assert.equal((await p(ADMIN, { carga_id: 999, chofer_id: B, motivo: "transbordo" })).status, 404);
  assert.equal((await p(ADMIN, { carga_id: 3, chofer_id: B, motivo: "transbordo" })).status, 409); // no es incidencia
  assert.equal((await p(ADMIN, { carga_id: 2, chofer_id: A, motivo: "transbordo" })).status, 409); // el mismo chofer
  assert.equal((await p(ADMIN, { carga_id: 2, chofer_id: CLIENTE, motivo: "transbordo" })).status, 404); // no es chofer
  for (const id of [SUSP, BLOQ, PEND]) assert.equal((await p(ADMIN, { carga_id: 2, chofer_id: id, motivo: "transbordo" })).status, 409, id);
  assert.deepEqual([db.T.cargas[1].estado, db.T.cargas[1].chofer_id], [ESTADO_INCIDENCIA, A]);
  assert.equal(db.T.auditoria_operaciones.length, 0);
});

test("reasignar: el chofer nuevo retoma en 'Carga retirada' (no cancelable); horarios anteriores en la auditoría", async () => {
  const db = base();
  const r = await procesarReasignarIncidencia(db, ADMIN, { carga_id: 2, chofer_id: B, motivo: "Transbordo en YPF Ruta 9 km 50" }, "cookie", AHORA);
  assert.equal(r.status, 200);
  const c = db.T.cargas.find((x) => x.id === 2);
  assert.deepEqual([c.estado, c.chofer_id, c.hora_aceptacion, c.tracking, c.pago_estado], [ESTADO_REANUDACION, B, AHORA.toISOString(), false, "pagado"]);
  assert.equal(ESTADO_REANUDACION, "Carga retirada");
  const a = db.T.auditoria_operaciones.at(-1);
  assert.equal(a.accion, "reasignar_incidencia");
  assert.deepEqual(a.detalle, {
    chofer_anterior: A, chofer_nuevo: B, motivo: "Transbordo en YPF Ruta 9 km 50", pago_estado: "pagado",
    hora_aceptacion_anterior: "2026-10-10T08:00:00Z", hora_inicio_anterior: "2026-10-10T09:00:00Z",
  });
  const upd = db.log.find((x) => x.tabla === "cargas" && x.op === "update");
  assert.deepEqual(upd.filtros.map((f) => [f.c, f.v]), [["id", 2], ["chofer_id", A], ["estado", ESTADO_INCIDENCIA]]);
  // "Carga retirada" no está entre los cancelables del chofer ni del cliente
  for (const p of ["app/api/cargas/cancelar-chofer/route.ts", "app/api/cargas/cancelar-cliente/route.ts"]) {
    const m = leer(p).match(/const ESTADOS_CANCELABLES = \[([^\]]*)\]/);
    assert.ok(m && !m[1].includes("Carga retirada") && !m[1].includes(ESTADO_INCIDENCIA), p);
  }
});

test("reasignar: si la incidencia cambió en el medio (otro admin) no pisa nada", async () => {
  const db = base();
  const orig = db.from;
  db.from = (t) => {
    const q = orig(t);
    if (t === "cargas") { const u = q.update.bind(q); q.update = (v) => { db.T.cargas.find((x) => x.id === 2).estado = ESTADO_REANUDACION; return u(v); }; }
    return q;
  };
  const r = await procesarReasignarIncidencia(db, ADMIN, { carga_id: 2, chofer_id: B, motivo: "transbordo" });
  assert.equal(r.status, 409);
  assert.equal(db.T.cargas.find((x) => x.id === 2).chofer_id, A);
});

test("incidencia en las pantallas: admin la ve con los activos y la reasigna; el cliente la sigue viendo; el chat supervisado", () => {
  const admin = leer("app/admin/page.tsx");
  assert.match(admin, /fetch\("\/api\/admin\/cargas\/incidencia\/reasignar"/);
  assert.match(admin, /"Descarga completada", ESTADO_INCIDENCIA,\n\]/);
  assert.doesNotMatch(admin, /requiere_forzar|forzar/);
  assert.match(leer("app/panel-cliente/page.tsx"), /"Cancelado por chofer", "Incidencia"\]/);
  assert.match(leer("app/components/historial-cliente.tsx"), /"Descarga completada", "Incidencia"\]/);
  // cliente suspendido puede escribir sobre su viaje en incidencia; chofer bloqueado no
  assert.equal(motivoChatCuenta({ rol: "cliente", estado_aprobacion: "suspendido" }, { estado: ESTADO_INCIDENCIA }), null);
  assert.notEqual(motivoChatCuenta({ rol: "chofer", estado_aprobacion: "bloqueado" }, { estado: ESTADO_INCIDENCIA }), null);
});

// ── Cambio manual de estado del admin ────────────────────────────────────────────────────────────────────────────────

test("admin estado: solo estados del flujo, sobre un viaje en curso con chofer; nunca 'pendiente' ni sobre una incidencia", async () => {
  const db = base();
  const p = (u, b) => procesarCambioEstadoAdmin(db, u, b, null, AHORA);
  assert.equal((await p(null, { carga_id: 3, nuevo_estado: "En ruta" })).status, 401);
  assert.equal((await p(B, { carga_id: 3, nuevo_estado: "En ruta" })).status, 403);
  assert.equal((await p(ADMIN_BLOQ, { carga_id: 3, nuevo_estado: "En ruta" })).status, 403);
  for (const e of ["pendiente", ESTADO_INCIDENCIA, "cualquier cosa", "", null]) {
    assert.equal((await p(ADMIN, { carga_id: 1, nuevo_estado: e })).status, 400, String(e));
  }
  assert.equal((await p(ADMIN, { carga_id: 2, nuevo_estado: "En ruta" })).status, 409); // incidencia
  assert.equal((await p(ADMIN, { carga_id: 4, nuevo_estado: "En ruta" })).status, 409); // sin chofer
  assert.equal((await p(ADMIN, { carga_id: 5, nuevo_estado: "En ruta" })).status, 409); // finalizado (ya cobrable)
  assert.deepEqual(db.T.cargas.map((c) => c.estado), ["En ruta", ESTADO_INCIDENCIA, "En camino", "pendiente", "Viaje finalizado"]);
  assert.equal(db.T.auditoria_operaciones.length, 0);
});

test("admin estado: cambio válido, condicionado al estado leído y auditado; finalizar apaga tracking y fija la hora", async () => {
  const db = base();
  const r = await procesarCambioEstadoAdmin(db, ADMIN, { carga_id: "3", nuevo_estado: "Viaje finalizado" }, "cookie", AHORA);
  assert.equal(r.status, 200);
  const c = db.T.cargas.find((x) => x.id === 3);
  assert.deepEqual([c.estado, c.tracking, c.hora_finalizacion], ["Viaje finalizado", false, AHORA.toISOString()]);
  const upd = db.log.find((x) => x.tabla === "cargas" && x.op === "update");
  assert.deepEqual(upd.filtros.map((f) => [f.c, f.v]), [["id", 3], ["estado", "En camino"], ["chofer_id", B]]);
  assert.deepEqual(db.T.auditoria_operaciones.at(-1).detalle, { estado_anterior: "En camino", estado_nuevo: "Viaje finalizado", chofer_id: B });
  assert.match(leer("app/api/admin/cargas/estado/route.ts"), /procesarCambioEstadoAdmin\(supabaseAdmin, auth\.userId, body, auth\.fuente\)/);
});

// ── Borrado de viajes ────────────────────────────────────────────────────────────────────────────────────────────────

test("borrar viaje: solo publicaciones sin chofer ni pago; el resto conserva su historial; auditado", () => {
  assert.equal(motivoNoEliminable({ estado: "pendiente", chofer_id: null, pago_estado: "pendiente_pago" }), null);
  assert.equal(motivoNoEliminable({ estado: "Cancelado por cliente", chofer_id: null, pago_estado: "rechazado" }), null);
  assert.notEqual(motivoNoEliminable({ estado: "pendiente", chofer_id: B }), null);
  for (const estado of ["Chofer asignado", "En ruta", ESTADO_INCIDENCIA, "Viaje finalizado"]) {
    assert.notEqual(motivoNoEliminable({ estado, chofer_id: null }), null, estado);
  }
  for (const pago of ["pagado", "pendiente_proceso", "requiere_revision"]) {
    assert.notEqual(motivoNoEliminable({ estado: "Cancelado por cliente", chofer_id: null, pago_estado: pago }), null, pago);
  }
  const s = sinComentarios(leer("app/api/admin/cargas/route.ts"));
  const del = s.slice(s.indexOf("export async function DELETE"));
  assert.ok(del.indexOf("motivoNoEliminable(carga)") < del.indexOf(".delete()"), "el control va antes del primer borrado");
  assert.match(del, /accion: "eliminar_viaje"/);
  assert.match(del, /usuario\.estado_aprobacion === "bloqueado"/);
});

// ── Webhook de pago ──────────────────────────────────────────────────────────────────────────────────────────────────

test("webhook: un pago aprobado solo publica la carga si todavía no tiene chofer; nunca hace retroceder un viaje", () => {
  const pago = { pagado_cliente: true, mp_status: "approved", mp_payment_id: "77", pago_estado: "pagado" };
  assert.deepEqual(camposPagoAprobado({ estado: "pendiente", chofer_id: null }, "77"), { estado: "pendiente", ...pago });
  assert.deepEqual(camposPagoAprobado({ estado: "pendiente_pago", chofer_id: null }, "77"), { estado: "pendiente", ...pago });
  assert.deepEqual(camposPagoAprobado({ estado: null, chofer_id: null }, "77"), { estado: "pendiente", ...pago });
  for (const estado of ["Chofer asignado", "Carga retirada", "En ruta", ESTADO_INCIDENCIA, "Viaje finalizado", "Cancelado por cliente"]) {
    assert.deepEqual(camposPagoAprobado({ estado, chofer_id: estado.startsWith("Cancelado") ? null : B }, "77"), pago, estado);
  }
  assert.deepEqual(camposPagoAprobado({ estado: "pendiente", chofer_id: B }, "77"), pago);
  const w = sinComentarios(leer("app/api/mercadopago/webhook/route.ts"));
  assert.match(w, /\.select\("id, mp_payment_id, pago_estado, estado, chofer_id"\)/);
  assert.match(w, /\.update\(camposPagoAprobado\(cargaActual, String\(paymentData\.id\)\)\)/);
  assert.doesNotMatch(w, /estado:\s+"pendiente"/);
});

// ── Bloqueo inmediato en TODAS las rutas autenticadas ────────────────────────────────────────────────────────────────

function archivosRutas(dir = join(RAIZ, "app/api")) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? archivosRutas(p) : n === "route.ts" ? [relative(RAIZ, p).split(sep).join("/")] : [];
  });
}

// Rutas cuya identidad la resuelve una biblioteca que ya aplica la regla de cuenta (o el módulo de empresas, que exige
// sesión estricta y rechaza ESTADOS_CUENTA_BLOQUEADOS en autorizarEmpresa / autorizarAdmin).
const DELEGAN = {
  "app/lib/adminArchivos.ts": /motivoBloqueoCuenta\(u\.data, "en_curso"\)/,
  "app/lib/archivosPrivados.ts": /motivoBloqueoCuenta\(u\.data, "en_curso"\)/,
  "app/lib/vehiculosServidor.ts": /motivoBloqueoCuenta\(u\.data, "en_curso"\)/,
  "app/lib/vueltaACasaServidor.ts": /motivoBloqueoCuenta\(usuario, "nueva"\)/,
  "app/lib/adminComisiones.ts": /usuario\.estado_aprobacion === "bloqueado"/,
  "app/lib/estadoChofer.ts": /motivoBloqueoCuenta/,
  "app/lib/paradasServidor.ts": /motivoBloqueoCuenta/,
  "app/lib/liberarViaje.ts": /estado_aprobacion === "bloqueado"/,
  "app/lib/estadoViajeAdmin.ts": /estado_aprobacion === "bloqueado"/,
  "app/lib/publicarCargaServidor.ts": /motivoBloqueoCuenta\(usuario, "nueva"\)/,
};

test("bloqueo inmediato: toda ruta con identidad de usuario rechaza una cuenta bloqueada (en la ruta o en su biblioteca)", () => {
  for (const [lib, re] of Object.entries(DELEGAN)) assert.match(sinComentarios(leer(lib)), re, lib);
  const faltan = [];
  for (const p of archivosRutas()) {
    const s = sinComentarios(leer(p));
    if (!/resolverUsuario\(/.test(s)) continue; // públicas o módulo de empresas (sesión estricta + autorizarEmpresa)
    const propia = /motivoBloqueoCuenta\(|motivoChatCuenta\(/.test(s);
    const delegada = Object.keys(DELEGAN).some((lib) => s.includes(`lib/${lib.slice("app/lib/".length).replace(/\.ts$/, "")}"`))
      && /procesar[A-Z]\w*\(|autorizarAdmin\(|identidadAdmin\w*\(/.test(s);
    if (!propia && !delegada) faltan.push(p);
  }
  assert.deepEqual(faltan, []);
});

test("bloqueo inmediato: las bibliotecas compartidas de admin también rechazan a un admin bloqueado", async () => {
  const db = base();
  assert.equal(await autorizarAdmin(db, ADMIN), null);
  assert.equal((await autorizarAdmin(db, ADMIN_BLOQ)).status, 403);
});

// ── Refuerzos tras la prueba de mutaciones (2026-10-11) ─────────────────────────────────────────────────────────────

test("reasignar: rechaza un viaje que no es incidencia aunque el chofer sea válido, y al MISMO chofer aunque esté reactivado", async () => {
  const db = base();
  const r1 = await procesarReasignarIncidencia(db, ADMIN, { carga_id: 1, chofer_id: B, motivo: "transbordo" }); // En ruta, chofer A
  assert.equal(r1.status, 409);
  assert.match(r1.body.error, /incidencia/);
  db.T.usuarios.find((u) => u.id === A).estado_aprobacion = "aprobado"; // el admin lo reactivó
  const r2 = await procesarReasignarIncidencia(db, ADMIN, { carga_id: 2, chofer_id: A, motivo: "transbordo" });
  assert.equal(r2.status, 409);
  assert.match(r2.body.error, /distinto del anterior/);
  assert.deepEqual([db.T.cargas[0].estado, db.T.cargas[1].estado], ["En ruta", ESTADO_INCIDENCIA]);
});

test("admin estado: sobre una incidencia explica que se resuelve con la reasignación", async () => {
  const r = await procesarCambioEstadoAdmin(base(), ADMIN, { carga_id: 2, nuevo_estado: "En ruta" });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /reasignación supervisada/);
});

test("webhook: un estado ya asignado nunca se republica, aunque falte el chofer_id (dato inconsistente)", () => {
  for (const estado of ["Chofer asignado", "En camino", ESTADO_INCIDENCIA]) {
    assert.equal("estado" in camposPagoAprobado({ estado, chofer_id: null }, "1"), false, estado);
  }
});

test("borrado: viaje, chat y billetera usan la misma regla y responden 409 ANTES de borrar; la UI corta ante el primer rechazo", () => {
  const cargas = sinComentarios(leer("app/api/admin/cargas/route.ts"));
  assert.match(cargas, /if \(noEliminable\) return NextResponse\.json\(\{ error: noEliminable \}, \{ status: 409 \}\);/);
  for (const p of ["app/api/chat/mensajes-viaje/route.ts", "app/api/admin/billetera/route.ts"]) {
    const s = sinComentarios(leer(p));
    const del = s.slice(s.indexOf("export async function DELETE"));
    const guarda = del.indexOf("if (noEliminable) return NextResponse.json({ error: noEliminable }, { status: 409 });");
    assert.ok(guarda > 0 && guarda < del.indexOf(".delete()"), p);
    assert.match(del, /motivoNoEliminable\(carga\)/, p);
  }
  assert.match(sinComentarios(leer("app/api/chat/mensajes-viaje/route.ts")), /resolverUsuario\(req, CRITICA\)/);
  const ui = leer("app/admin/page.tsx");
  assert.match(ui, /for \(const \[url, cuerpo\] of pasos\) \{[\s\S]{0,900}if \(!r\.ok\) \{[\s\S]{0,300}return;/);
});

test("bloqueo inmediato: CADA handler (GET/POST/PATCH/DELETE) de una ruta tiene su propio control, no solo uno por archivo", () => {
  const faltan = [];
  for (const p of archivosRutas()) {
    const s = sinComentarios(leer(p));
    const handlers = s.split(/export async function (?:GET|POST|PATCH|PUT|DELETE)\b/).slice(1);
    for (const h of handlers) {
      if (!/resolverUsuario\(/.test(h)) continue;
      if (/motivoBloqueoCuenta\(|motivoChatCuenta\(|estado_aprobacion === "bloqueado"/.test(h)) continue;
      if (/procesar[A-Z]\w*\(|autorizarAdmin\(|identidadAdmin\w*\(/.test(h)) continue; // delega (ver DELEGAN)
      faltan.push(p);
    }
  }
  assert.deepEqual(faltan, []);
});
