import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  contraparte, denunciar, cambiarBloqueo, estadoBloqueo, motivoEnvioBloqueado, filtrarMensajesBloqueados, bloqueadosPor,
  listarReportes, resolverReporte, MENSAJE_CHAT_BLOQUEADO,
} from "./servidor.ts";

const CLI = "11111111-1111-4111-8111-111111111111";
const CHO = "22222222-2222-4222-8222-222222222222";
const ADM = "33333333-3333-4333-8333-333333333333";
const OTRO = "44444444-4444-4444-8444-444444444444";
const MSG_CHO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MSG_CLI = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MSG_ADM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** Doble mínimo de PostgREST en memoria. `sinTablas` simula que M1 no está aplicada. */
function crearDb({ sinTablas = false } = {}) {
  const d = {
    usuarios: [
      { id: CLI, rol: "cliente", nombre: "Cliente", eliminado: false, estado_aprobacion: "aprobado" },
      { id: CHO, rol: "chofer", nombre: "Chofer", eliminado: false, estado_aprobacion: "aprobado" },
      { id: ADM, rol: "admin", nombre: "Admin", eliminado: false, estado_aprobacion: "aprobado" },
      { id: OTRO, rol: "chofer", nombre: "Otro", eliminado: false, estado_aprobacion: "bloqueado" },
    ],
    cargas: [{ id: 7, cliente_id: CLI, chofer_id: CHO }, { id: 8, cliente_id: CLI, chofer_id: null }, { id: 9, cliente_id: CLI, chofer_id: ADM }],
    mensajes_viaje: [
      { id: MSG_CHO, viaje_id: 7, remitente_id: CHO, tipo_chat: "viaje", mensaje: "texto ofensivo" },
      { id: MSG_CLI, viaje_id: 7, remitente_id: CLI, tipo_chat: "viaje", mensaje: "hola" },
      { id: MSG_ADM, viaje_id: 7, remitente_id: ADM, tipo_chat: "soporte_cliente", mensaje: "soporte" },
    ],
    reportes_contenido: [], bloqueos_usuarios: [],
  };
  let seq = 0;
  const NUEVAS = ["reportes_contenido", "bloqueos_usuarios"];
  const from = (t) => {
    const f = []; let op = "select", payload = null, modo = "lista", devolver = false, head = false, conCount = false;
    const b = {
      select(_c, o) { if (op === "select") { head = !!o?.head; conCount = o?.count === "exact"; } else devolver = true; return b; },
      insert(p) { op = "insert"; payload = p; return b; }, update(p) { op = "update"; payload = p; return b; },
      delete() { op = "delete"; return b; },
      eq(c, v) { f.push((r) => r[c] === v); return b; }, in(c, vs) { f.push((r) => vs.includes(r[c])); return b; },
      is(c, v) { f.push((r) => (r[c] ?? null) === v); return b; },
      order() { return b; }, limit() { return b; }, maybeSingle() { modo = "uno"; return b; },
      then(res, rej) { return Promise.resolve(ejecutar()).then(res, rej); },
    };
    function ejecutar() {
      if (sinTablas && NUEVAS.includes(t)) return { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
      const filas = d[t]; const match = filas.filter((r) => f.every((g) => g(r)));
      if (op === "insert") {
        if (t === "bloqueos_usuarios" && filas.some((r) => r.bloqueador_id === payload.bloqueador_id && r.bloqueado_id === payload.bloqueado_id)) return { data: null, error: { code: "23505" } };
        if (t === "reportes_contenido" && payload.mensaje_id && filas.some((r) => r.denunciante_id === payload.denunciante_id && r.mensaje_id === payload.mensaje_id)) return { data: null, error: { code: "23505" } };
        filas.push({ id: ++seq, estado: "pendiente", created_at: new Date().toISOString(), resuelto_at: null, ...payload });
        return { data: null, error: null };
      }
      if (op === "update") { match.forEach((r) => Object.assign(r, payload)); return { data: devolver ? match.map((r) => ({ id: r.id })) : null, error: null }; }
      if (op === "delete") { d[t] = filas.filter((r) => !match.includes(r)); return { data: null, error: null }; }
      if (head) return { data: null, count: match.length, error: null };
      if (modo === "uno") return { data: match[0] ?? null, error: null };
      return { data: match.map((r) => ({ ...r })), error: null, ...(conCount ? { count: match.length } : {}) };
    }
    return b;
  };
  return { from, d };
}
const silenciar = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test("contraparte: cliente ↔ transportista; ajenos y viajes sin transportista → null", () => {
  assert.equal(contraparte({ id: 7, cliente_id: CLI, chofer_id: CHO }, CLI), CHO);
  assert.equal(contraparte({ id: 7, cliente_id: CLI, chofer_id: CHO }, CHO), CLI);
  assert.equal(contraparte({ id: 7, cliente_id: CLI, chofer_id: CHO }, OTRO), null);
  assert.equal(contraparte({ id: 8, cliente_id: CLI, chofer_id: null }, CLI), null);
});

test("denunciar un mensaje: guarda copia del texto, valida motivo, viaje, autor y evita duplicados", async () => {
  const db = crearDb();
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_CHO, motivo: "inventado" })).status, 400);
  const r = await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_CHO, motivo: "lenguaje_ofensivo", detalle: "  me insultó  " });
  assert.equal(r.status, 201);
  assert.equal(db.d.reportes_contenido.length, 1);
  const rep = db.d.reportes_contenido[0];
  assert.deepEqual([rep.denunciante_id, rep.denunciado_id, rep.viaje_id, rep.mensaje_texto, rep.detalle], [CLI, CHO, 7, "texto ofensivo", "me insultó"]);
  const dup = await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_CHO, motivo: "lenguaje_ofensivo" });
  assert.equal(dup.status, 201); assert.equal(dup.body.duplicada, true); assert.equal(db.d.reportes_contenido.length, 1);
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_CLI, motivo: "otro" })).status, 400, "mensaje propio");
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_ADM, motivo: "otro" })).status, 404, "chat de soporte");
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, mensaje_id: "no-uuid", motivo: "otro" })).status, 400);
});

test("denunciar: solo participantes; no al soporte; cuentas bloqueadas no denuncian; con bloquear también bloquea", async () => {
  const db = crearDb();
  assert.equal((await denunciar(db, OTRO, { viaje_id: 7, motivo: "otro" })).status, 403, "cuenta bloqueada");
  assert.equal((await denunciar(db, ADM, { viaje_id: 7, motivo: "otro" })).status, 403, "admin no participa");
  assert.equal((await denunciar(db, CLI, { viaje_id: 8, motivo: "otro" })).status, 403, "sin contraparte");
  assert.equal((await denunciar(db, CLI, { viaje_id: 9, motivo: "otro" })).status, 400, "no se denuncia al soporte");
  assert.equal((await denunciar(db, CLI, { viaje_id: 999, motivo: "otro" })).status, 404);
  const r = await denunciar(db, CHO, { viaje_id: 7, motivo: "acoso_o_amenazas", bloquear: true });
  assert.equal(r.status, 201); assert.equal(r.body.bloqueado_por_mi, true);
  assert.deepEqual(db.d.bloqueos_usuarios.map((x) => [x.bloqueador_id, x.bloqueado_id]), [[CHO, CLI]]);
});

test("denuncia al usuario (sin mensaje): no se repite mientras haya una pendiente; resuelta, se puede volver a denunciar", async () => {
  const db = crearDb();
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, motivo: "acoso_o_amenazas" })).body.duplicada, false);
  const dup = await denunciar(db, CLI, { viaje_id: 7, motivo: "otro", bloquear: true });
  assert.equal(dup.status, 201); assert.equal(dup.body.duplicada, true); assert.equal(dup.body.bloqueado_por_mi, true);
  assert.equal(db.d.reportes_contenido.length, 1);
  db.d.reportes_contenido[0].estado = "resuelto_sin_accion";
  assert.equal((await denunciar(db, CLI, { viaje_id: 7, motivo: "otro" })).body.duplicada, false);
  assert.equal(db.d.reportes_contenido.length, 2);
});

test("bloqueo: idempotente, reversible, en ambas direcciones para enviar; el admin no se bloquea ni queda bloqueado", async () => {
  const db = crearDb();
  assert.equal((await cambiarBloqueo(db, CLI, { viaje_id: 7 }, true)).status, 200);
  assert.equal((await cambiarBloqueo(db, CLI, { viaje_id: 7 }, true)).status, 200, "doble clic");
  assert.equal(db.d.bloqueos_usuarios.length, 1);
  const e1 = await estadoBloqueo(db, CLI, 7), e2 = await estadoBloqueo(db, CHO, 7);
  assert.deepEqual([e1.body.bloqueado_por_mi, e1.body.me_bloqueo, e2.body.bloqueado_por_mi, e2.body.me_bloqueo], [true, false, false, true]);
  const carga = db.d.cargas[0];
  assert.equal(await motivoEnvioBloqueado(db, { id: CHO, rol: "chofer" }, carga, "viaje"), MENSAJE_CHAT_BLOQUEADO, "el bloqueado no escribe");
  assert.equal(await motivoEnvioBloqueado(db, { id: CLI, rol: "cliente" }, carga, "viaje"), MENSAJE_CHAT_BLOQUEADO, "quien bloquea tampoco");
  assert.equal(await motivoEnvioBloqueado(db, { id: CHO, rol: "chofer" }, carga, "soporte_chofer"), null, "el soporte sigue");
  assert.equal(await motivoEnvioBloqueado(db, { id: ADM, rol: "admin" }, carga, "viaje"), null, "el admin supervisa");
  assert.equal((await cambiarBloqueo(db, CLI, { viaje_id: 9 }, true)).status, 400, "no se bloquea al soporte");
  assert.equal((await cambiarBloqueo(db, CLI, { viaje_id: 7 }, false)).status, 200);
  assert.equal(db.d.bloqueos_usuarios.length, 0);
  assert.equal(await motivoEnvioBloqueado(db, { id: CHO, rol: "chofer" }, carga, "viaje"), null);
});

test("lectura: quien bloquea deja de ver los mensajes del bloqueado en el chat del viaje; el admin ve todo", async () => {
  const db = crearDb();
  await cambiarBloqueo(db, CLI, { viaje_id: 7 }, true);
  const ocultos = await bloqueadosPor(db, CLI);
  const msgs = db.d.mensajes_viaje;
  assert.deepEqual(filtrarMensajesBloqueados(msgs, ocultos, false).map((m) => m.id), [MSG_CLI, MSG_ADM]);
  assert.equal(filtrarMensajesBloqueados(msgs, ocultos, true).length, 3);
  assert.equal(filtrarMensajesBloqueados(msgs, await bloqueadosPor(db, CHO), false).length, 3, "el bloqueado sigue viendo el historial");
});

test("sin M1 aplicada: el chat funciona igual (sin bloqueos) y denunciar/bloquear responden 503", async () => {
  const db = crearDb({ sinTablas: true });
  await silenciar(async () => {
    assert.equal(await motivoEnvioBloqueado(db, { id: CHO, rol: "chofer" }, db.d.cargas[0], "viaje"), null);
    assert.equal((await bloqueadosPor(db, CLI)).size, 0);
    assert.equal((await denunciar(db, CLI, { viaje_id: 7, motivo: "otro" })).status, 503);
    assert.equal((await cambiarBloqueo(db, CLI, { viaje_id: 7 }, true)).status, 503);
  });
});

test("admin: lista con nombres, exige resolución escrita, no re-resuelve; no-admin → 403", async () => {
  const db = crearDb();
  await denunciar(db, CLI, { viaje_id: 7, mensaje_id: MSG_CHO, motivo: "lenguaje_ofensivo" });
  assert.equal((await listarReportes(db, CLI, null)).status, 403);
  const l = await listarReportes(db, ADM, null);
  assert.equal(l.status, 200); assert.equal(l.body.pendientes, 1);
  assert.equal(l.body.reportes[0].denunciado.nombre, "Chofer");
  const id = l.body.reportes[0].id;
  assert.equal((await resolverReporte(db, ADM, id, { estado: "resuelto_con_accion" })).status, 400, "sin resolución");
  assert.equal((await resolverReporte(db, ADM, id, { estado: "borrar", resolucion: "x" })).status, 400);
  assert.equal((await resolverReporte(db, CHO, id, { estado: "resuelto_con_accion", resolucion: "x" })).status, 403);
  assert.equal((await resolverReporte(db, ADM, id, { estado: "resuelto_con_accion", resolucion: "Cuenta suspendida 7 días" })).status, 200);
  assert.equal(db.d.reportes_contenido[0].resuelto_por, ADM);
  assert.equal((await resolverReporte(db, ADM, id, { estado: "resuelto_sin_accion", resolucion: "otra" })).status, 409);
});

test("rutas: chat/mensaje aplica el bloqueo antes de insertar; chat/mensajes filtra; las rutas nuevas exigen sesión firmada", () => {
  const raiz = new URL("../../", import.meta.url);
  const envio = readFileSync(new URL("api/chat/mensaje/route.ts", raiz), "utf8");
  assert.ok(envio.indexOf("motivoEnvioBloqueado(") > -1 && envio.indexOf("motivoEnvioBloqueado(") < envio.indexOf('.from("mensajes_viaje")'));
  const lectura = readFileSync(new URL("api/chat/mensajes/route.ts", raiz), "utf8");
  assert.equal((lectura.match(/filtrarMensajesBloqueados\(/g) ?? []).length, 2, "modo simple y modo lote");
  for (const r of ["api/chat/reportes/route.ts", "api/chat/bloqueos/route.ts", "api/admin/reportes-contenido/route.ts", "api/admin/reportes-contenido/[id]/route.ts"]) {
    const t = readFileSync(new URL(r, raiz), "utf8");
    assert.match(t, /requerirSesion\(req\)/, r);
    assert.doesNotMatch(t, /x-user-id"\)|resolverUsuario/, r);
  }
});

test("migración M1: solo service_role, RLS, sin policies, revoca la secuencia; rollback con guarda", () => {
  const raiz = new URL("../../../", import.meta.url);
  const sql = readFileSync(new URL("supabase/migrations/20261204_moderacion_chat.sql", raiz), "utf8");
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.reportes_contenido, public\.bloqueos_usuarios FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON SEQUENCE public\.reportes_contenido_id_seq FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /CREATE POLICY/i);
  assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE FROM|TRUNCATE|DROP)\b/im, "no toca datos existentes");
  const rb = readFileSync(new URL("supabase/rollbacks/20261204_moderacion_chat.rollback.sql", raiz), "utf8");
  assert.match(rb, /Rollback M1 ABORTADO/);
});
