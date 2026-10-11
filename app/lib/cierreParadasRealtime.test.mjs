import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { motivoBloqueoCuenta, MENSAJE_BLOQUEADA } from "./estadoCuenta.ts";
import { procesarLiberarViaje } from "./liberarViaje.ts";
import { procesarLeerParadas, procesarCompletarParada, idsDesdeQuery, MAX_CARGAS_PARADAS } from "./paradasServidor.ts";
import { motivoChatCuenta, MENSAJE_CHAT_SUSPENDIDA } from "./chatCuenta.ts";
import { resolverUsuario, modoAuthCritico, CRITICA, firmarSesion } from "./auth/sesion.ts";
import { ESTADOS_CUENTA_BLOQUEADOS } from "./empresas/autorizarEmpresa.ts";
import { ACCIONES_CUENTA_QUE_SUSPENDEN } from "./empresas/adminEmpresas.ts";
import { crearDb } from "./empresas/dbFalsa.testutil.mjs";

/**
 * Cierre post revisión final (2026-10-11): bloqueo operativo inmediato y reasignación de viajes, chat de cuentas
 * suspendidas, `paradas_viaje` por el servidor (S6), Realtime (S7) y rutas críticas con modo de autenticación propio.
 */

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/^\s*--.*$/gm, "");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AHORA = new Date("2026-10-11T12:00:00Z");

const ADMIN = uid(1), CHOFER = uid(2), OTRO_CHOFER = uid(3), CLIENTE = uid(4), OTRO_CLIENTE = uid(5);
const SUSP = uid(6), BLOQ = uid(7), PEND = uid(8);

function base(extra = {}) {
  return crearDb({
    usuarios: [
      { id: ADMIN, rol: "admin", eliminado: false, estado_aprobacion: "aprobado" },
      { id: CHOFER, rol: "chofer", eliminado: false, estado_aprobacion: "aprobado" },
      { id: OTRO_CHOFER, rol: "chofer", eliminado: false, estado_aprobacion: "aprobado" },
      { id: CLIENTE, rol: "cliente", eliminado: false, estado_aprobacion: "pendiente" },
      { id: OTRO_CLIENTE, rol: "cliente", eliminado: false, estado_aprobacion: "pendiente" },
      { id: SUSP, rol: "chofer", eliminado: false, estado_aprobacion: "suspendido" },
      { id: BLOQ, rol: "chofer", eliminado: false, estado_aprobacion: "bloqueado" },
      { id: PEND, rol: "chofer", eliminado: false, estado_aprobacion: "pendiente" },
    ],
    cargas: [
      { id: 1, cliente_id: CLIENTE, chofer_id: CHOFER, estado: "En camino", pago_estado: "pagado" },
      { id: 2, cliente_id: CLIENTE, chofer_id: null, estado: "pendiente" },
      { id: 3, cliente_id: OTRO_CLIENTE, chofer_id: OTRO_CHOFER, estado: "En ruta" },
      { id: 4, cliente_id: CLIENTE, chofer_id: SUSP, estado: "Carga retirada" },
      { id: 5, cliente_id: CLIENTE, chofer_id: BLOQ, estado: "Chofer asignado" },
      { id: 6, cliente_id: CLIENTE, chofer_id: CHOFER, estado: "Viaje finalizado" },
    ],
    paradas_viaje: [
      { id: 11, carga_id: 1, orden: 1, tipo: "retiro", direccion: "A", estado: "completada", completada_at: "2026-10-10T00:00:00Z" },
      { id: 12, carga_id: 1, orden: 2, tipo: "entrega", direccion: "B", estado: "pendiente", completada_at: null },
      { id: 21, carga_id: 2, orden: 1, tipo: "retiro", direccion: "C", estado: "pendiente", completada_at: null },
      { id: 31, carga_id: 3, orden: 1, tipo: "entrega", direccion: "D-ajena", estado: "pendiente", completada_at: null },
      { id: 41, carga_id: 4, orden: 1, tipo: "entrega", direccion: "E", estado: "pendiente", completada_at: null },
      { id: 51, carga_id: 5, orden: 1, tipo: "entrega", direccion: "F", estado: "pendiente", completada_at: null },
      { id: 61, carga_id: 6, orden: 1, tipo: "entrega", direccion: "G", estado: "pendiente", completada_at: null },
    ],
    auditoria_operaciones: [],
    ...extra,
  });
}

// ── Estado de cuenta: bloqueo inmediato ──────────────────────────────────────────────────────────────────────────────

test("bloqueado corta lo NUEVO y lo EN CURSO (todo rol); suspendido sigue terminando lo en curso", () => {
  for (const rol of ["chofer", "cliente", "empresa"]) {
    const u = { rol, eliminado: false, estado_aprobacion: "bloqueado" };
    assert.equal(motivoBloqueoCuenta(u, "nueva"), MENSAJE_BLOQUEADA);
    assert.equal(motivoBloqueoCuenta(u, "en_curso"), MENSAJE_BLOQUEADA);
  }
  assert.equal(motivoBloqueoCuenta({ rol: "chofer", estado_aprobacion: "suspendido" }, "en_curso"), null);
  assert.notEqual(motivoBloqueoCuenta({ rol: "cliente", estado_aprobacion: "suspendido" }, "nueva"), null);
  assert.ok(ESTADOS_CUENTA_BLOQUEADOS.includes("bloqueado"));
  assert.ok(ACCIONES_CUENTA_QUE_SUSPENDEN.includes("bloquear"));
});

test("login y operaciones nuevas: ningún chequeo suelto de 'suspendido' que deje pasar una cuenta bloqueada", () => {
  const login = leer("app/api/auth/login/route.ts");
  assert.match(login, /estado_aprobacion === "bloqueado"\)/);
  for (const p of ["app/api/cargas/aceptar/route.ts", "app/api/cargas/republicar/route.ts", "app/api/mercadopago/crear-preferencia/route.ts",
    "app/api/tarifas/cotizar/route.ts", "app/lib/publicarCargaServidor.ts"]) {
    const s = sinComentarios(leer(p));
    assert.match(s, /motivoBloqueoCuenta\(usuario, "nueva"\)/, p);
    assert.doesNotMatch(s, /estado_aprobacion === "suspendido"/, p);
  }
});

test("admin: 'bloquear' exige motivo, saca de línea, informa viajes en curso y audita todo cambio de cuenta", () => {
  const s = sinComentarios(leer("app/api/admin/usuarios/[id]/estado/route.ts"));
  assert.match(s, /bloquear:\s+\{ estado_aprobacion: "bloqueado", online: false \}/);
  assert.match(s, /suspender:\s+\{ estado_aprobacion: "suspendido", online: false \}/);
  assert.match(s, /accion === "bloquear" && \(motivo\.length < 3/);
  assert.match(s, /registrarAuditoria\(supabaseAdmin, \{[\s\S]*accion: `cuenta_\$\{accion\}`/);
  assert.match(s, /viajes_en_curso: viajesEnCurso/);
  // nunca borra: no hay delete en la ruta
  assert.doesNotMatch(s, /\.delete\(/);
});

// ── Liberar viajes para reasignarlos ─────────────────────────────────────────────────────────────────────────────────

test("liberar: solo admin, con motivo, sobre un viaje en curso con chofer", async () => {
  const db = base();
  assert.equal((await procesarLiberarViaje(db, null, { carga_id: 5, motivo: "fraude" })).status, 401);
  assert.equal((await procesarLiberarViaje(db, CHOFER, { carga_id: 5, motivo: "fraude" })).status, 403);
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: 5 })).status, 400);
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: "x", motivo: "fraude" })).status, 400);
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: 999, motivo: "fraude" })).status, 404);
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: 2, motivo: "fraude" })).status, 409);  // sin chofer
  assert.equal((await procesarLiberarViaje(db, ADMIN, { carga_id: 6, motivo: "fraude" })).status, 409);  // finalizado
  assert.equal(db.T.cargas.find((c) => c.id === 5).chofer_id, BLOQ);
});

test("liberar antes del retiro: vuelve a 'pendiente' sin chofer, conserva paradas/pago y queda auditado", async () => {
  const db = base();
  const r = await procesarLiberarViaje(db, ADMIN, { carga_id: 5, motivo: "fraude confirmado" }, "cookie", AHORA);
  assert.equal(r.status, 200);
  const c = db.T.cargas.find((x) => x.id === 5);
  assert.deepEqual([c.estado, c.chofer_id, c.tracking], ["pendiente", null, false]);
  assert.equal(db.T.paradas_viaje.filter((p) => p.carga_id === 5).length, 1);
  const a = db.T.auditoria_operaciones.at(-1);
  assert.equal(a.accion, "liberar_viaje");
  assert.equal(a.usuario_id, ADMIN);
  assert.deepEqual(a.detalle, { chofer_anterior: BLOQ, estado_anterior: "Chofer asignado", pago_estado: null, motivo: "fraude confirmado" });
  assert.equal(r.body.incidencia, false);
  // el update va condicionado al chofer y al estado leídos
  const upd = db.log.find((x) => x.tabla === "cargas" && x.op === "update");
  assert.deepEqual(upd.filtros.map((f) => [f.c, f.v]), [["id", 5], ["chofer_id", BLOQ], ["estado", "Chofer asignado"]]);
});

test("liberar con la carga ya retirada: NUNCA vuelve a disponibles (ni con forzar); pasa a Incidencia con el mismo chofer", async () => {
  const db = base();
  const r = await procesarLiberarViaje(db, ADMIN, { carga_id: 4, motivo: "disposición legal", forzar: true }, "cookie", AHORA);
  assert.equal(r.status, 200);
  assert.equal(r.body.incidencia, true);
  const c = db.T.cargas.find((x) => x.id === 4);
  assert.deepEqual([c.estado, c.chofer_id, c.tracking], ["Incidencia", SUSP, false]);
  assert.equal(db.T.auditoria_operaciones.at(-1).accion, "abrir_incidencia");
});

test("liberar: si el viaje cambió en el medio no pisa nada (409)", async () => {
  const db = base();
  const orig = db.from;
  db.from = (t) => {
    const q = orig(t);
    if (t === "cargas") { const u = q.update.bind(q); q.update = (v) => { db.T.cargas.find((x) => x.id === 1).chofer_id = OTRO_CHOFER; return u(v); }; }
    return q;
  };
  const r = await procesarLiberarViaje(db, ADMIN, { carga_id: 1, motivo: "riesgo grave" });
  assert.equal(r.status, 409);
  assert.equal(db.T.cargas.find((x) => x.id === 1).chofer_id, OTRO_CHOFER);
});

test("la UI del admin usa la ruta de liberación y pide motivo para el bloqueo inmediato", () => {
  const s = leer("app/admin/page.tsx");
  assert.match(s, /fetch\("\/api\/admin\/cargas\/liberar"/);
  assert.match(s, /bloqueado:\s+"bloquear"/);
  assert.match(s, /accion: accionPorValor\[valor\], \.\.\.\(motivo \? \{ motivo \} : \{\}\)/);
});

// ── Chat de cuentas suspendidas ──────────────────────────────────────────────────────────────────────────────────────

test("chat: suspendida solo escribe sobre un viaje EN CURSO; bloqueada/eliminada no escribe; admin supervisa", () => {
  const susp = { rol: "cliente", estado_aprobacion: "suspendido" };
  assert.equal(motivoChatCuenta(susp, { estado: "En ruta" }), null);
  assert.equal(motivoChatCuenta(susp, { estado: "pendiente" }), MENSAJE_CHAT_SUSPENDIDA);
  assert.equal(motivoChatCuenta(susp, { estado: "Viaje finalizado" }), MENSAJE_CHAT_SUSPENDIDA);
  assert.equal(motivoChatCuenta({ rol: "chofer", estado_aprobacion: "bloqueado" }, { estado: "En ruta" }), MENSAJE_BLOQUEADA);
  assert.notEqual(motivoChatCuenta({ rol: "chofer", eliminado: true }, { estado: "En ruta" }), null);
  assert.equal(motivoChatCuenta({ rol: "cliente", estado_aprobacion: "pendiente" }, { estado: "pendiente" }), null);
  assert.equal(motivoChatCuenta({ rol: "admin", estado_aprobacion: "aprobado" }, { estado: "pendiente" }), null);
  assert.notEqual(motivoChatCuenta({ rol: "admin", eliminado: true }, { estado: "En ruta" }), null);

  const ruta = sinComentarios(leer("app/api/chat/mensaje/route.ts"));
  assert.match(ruta, /select\("id, rol, nombre, eliminado, estado_aprobacion"\)/);
  assert.match(ruta, /select\("id, cliente_id, chofer_id, estado"\)/);
  // la regla se aplica ANTES de insertar, y el mensaje de una cuenta suspendida queda auditado (sin su texto)
  assert.ok(ruta.indexOf("motivoChatCuenta(usuario, carga)") < ruta.indexOf(`.from("mensajes_viaje")`));
  assert.match(ruta, /if \(motivoChat\) return NextResponse\.json\(\{ error: motivoChat \}, \{ status: 403 \}\);/);
  assert.match(ruta, /accion: "chat_mensaje"[\s\S]*largo: mensaje\.trim\(\)\.length/);
});

// ── paradas_viaje por el servidor ────────────────────────────────────────────────────────────────────────────────────

const direcciones = (r) => r.body.paradas.map((p) => p.direccion);

test("leer paradas: cliente solo las suyas; chofer las suyas y las disponibles; admin todas; nada ajeno", async () => {
  const db = base();
  assert.deepEqual(direcciones(await procesarLeerParadas(db, CLIENTE, "1,2,3")), ["A", "B", "C"]);
  assert.deepEqual(direcciones(await procesarLeerParadas(db, OTRO_CLIENTE, "1,2,3")), ["D-ajena"]);
  assert.deepEqual(direcciones(await procesarLeerParadas(db, CHOFER, "1,2,3")), ["A", "B", "C"]);
  assert.deepEqual(direcciones(await procesarLeerParadas(db, ADMIN, "3,1")), ["A", "B", "D-ajena"]);
  // chofer no habilitado: sus viajes sí, las disponibles no
  assert.deepEqual(direcciones(await procesarLeerParadas(db, SUSP, "2,4")), ["E"]);
  assert.deepEqual(direcciones(await procesarLeerParadas(db, PEND, "2")), []);
  // "pendiente" pero con chofer asignado (dato inconsistente): no es disponible para otro chofer
  db.T.cargas.push({ id: 7, cliente_id: OTRO_CLIENTE, chofer_id: OTRO_CHOFER, estado: "pendiente" });
  db.T.paradas_viaje.push({ id: 71, carga_id: 7, orden: 1, tipo: "retiro", direccion: "H-ajena", estado: "pendiente" });
  assert.deepEqual(direcciones(await procesarLeerParadas(db, CHOFER, "7")), []);
  // columnas explícitas (nunca select *)
  assert.ok(db.log.filter((x) => x.tabla === "paradas_viaje").every((x) => x.op === "select"));
});

test("leer paradas: sin identidad 401, bloqueado 403, ids inválidos 400, lista vacía sin consultar", async () => {
  const db = base();
  assert.equal((await procesarLeerParadas(db, null, "1")).status, 401);
  assert.equal((await procesarLeerParadas(db, uid(99), "1")).status, 401);
  assert.equal((await procesarLeerParadas(db, BLOQ, "5")).status, 403);
  assert.equal((await procesarLeerParadas(db, CLIENTE, "1,abc")).status, 400);
  assert.equal((await procesarLeerParadas(db, CLIENTE, "-1")).status, 400);
  const muchos = Array.from({ length: MAX_CARGAS_PARADAS + 1 }, (_, i) => i + 1).join(",");
  assert.equal((await procesarLeerParadas(db, CLIENTE, muchos)).status, 400);
  assert.deepEqual(idsDesdeQuery("3, 3,4"), [3, 4]);
  const antes = db.log.length;
  assert.deepEqual((await procesarLeerParadas(db, CLIENTE, "")).body, { paradas: [] });
  assert.equal(db.log.length, antes + 1); // solo el usuario
});

test("completar parada: solo el chofer asignado, viaje en curso, hora del servidor, idempotente", async () => {
  const db = base();
  assert.equal((await procesarCompletarParada(db, CLIENTE, { parada_id: 12 })).status, 403);
  assert.equal((await procesarCompletarParada(db, OTRO_CHOFER, { parada_id: 12 })).status, 403);
  assert.equal((await procesarCompletarParada(db, CHOFER, { parada_id: 31 })).status, 403);
  assert.equal((await procesarCompletarParada(db, CHOFER, { parada_id: 61 })).status, 422); // viaje finalizado
  assert.equal((await procesarCompletarParada(db, CHOFER, { parada_id: "x" })).status, 400);
  assert.equal((await procesarCompletarParada(db, CHOFER, { parada_id: 999 })).status, 404);
  const r = await procesarCompletarParada(db, CHOFER, { parada_id: 12, completada_at: "1999-01-01" }, AHORA);
  assert.equal(r.status, 200);
  const p = db.T.paradas_viaje.find((x) => x.id === 12);
  assert.deepEqual([p.estado, p.completada_at], ["completada", AHORA.toISOString()]);
  const otra = await procesarCompletarParada(db, CHOFER, { parada_id: 11 }, AHORA);
  assert.equal(otra.body.ya_completada, true);
  assert.equal(db.T.paradas_viaje.find((x) => x.id === 11).completada_at, "2026-10-10T00:00:00Z");
});

test("completar parada: chofer suspendido termina su viaje; bloqueado no", async () => {
  const db = base();
  assert.equal((await procesarCompletarParada(db, SUSP, { parada_id: 41 })).status, 200);
  assert.equal((await procesarCompletarParada(db, BLOQ, { parada_id: 51 })).status, 403);
  assert.equal(db.T.paradas_viaje.find((x) => x.id === 51).estado, "pendiente");
});

function archivosApp(dir = join(RAIZ, "app")) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "api" ? [] : archivosApp(p);
    return /\.(tsx?|mjs)$/.test(n) && !n.endsWith(".test.mjs") ? [relative(RAIZ, p).split(sep).join("/")] : [];
  });
}

test("el navegador ya no toca paradas_viaje ni se suscribe a tablas no publicadas", () => {
  const cliente = archivosApp().filter((p) => !p.startsWith("app/lib/") || /Cliente\.ts$/.test(p));
  const conParadas = cliente.filter((p) => /from\(\s*["']paradas_viaje["']\s*\)|table:\s*["']paradas_viaje["']/.test(leer(p)));
  assert.deepEqual(conParadas, []);
  const conUsuariosRt = cliente.filter((p) => /table:\s*["']usuarios["']/.test(leer(p)));
  assert.deepEqual(conUsuariosRt, []);
  for (const p of ["app/admin/page.tsx", "app/components/historial-chofer.tsx", "app/components/historial-cliente.tsx",
    "app/panel-chofer/page.tsx", "app/panel-cliente/page.tsx", "app/viaje-activo/page.tsx"]) {
    assert.match(leer(p), /leerParadas\(/, p);
  }
  assert.match(leer("app/viaje-activo/page.tsx"), /completarParada\(/);
});

// ── S6 / S7 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const S6 = "supabase/migrations/20261012_cerrar_acceso_anon_paradas_viaje.sql";
const S6R = "supabase/rollbacks/20261012_cerrar_acceso_anon_paradas_viaje.rollback.sql";
const S7 = "supabase/migrations/20261012_quitar_tablas_realtime_publico.sql";
const S7R = "supabase/rollbacks/20261012_quitar_tablas_realtime_publico.rollback.sql";

test("S6: guarda de definiciones exactas, retira las 3 policies, revoca tabla y secuencia, verifica service_role", () => {
  const s = sinComentarios(leer(S6));
  assert.match(s, /^BEGIN;/m);
  assert.match(s, /^COMMIT;/m);
  for (const nombre of ["permitir leer paradas anon y authenticated", "permitir actualizar paradas anon y authenticated", "permitir insertar paradas anon y authenticated"]) {
    assert.match(s, new RegExp(`DROP POLICY IF EXISTS "${nombre}" ON public\\.paradas_viaje;`));
    assert.match(s, new RegExp(`definición inesperada[\\s\\S]*`));
  }
  assert.match(s, /cmd = 'SELECT'[\s\S]*qual = 'true'/);
  assert.match(s, /cmd = 'UPDATE'[\s\S]*qual = 'true' AND with_check = 'true'/);
  assert.match(s, /REVOKE ALL ON TABLE public\.paradas_viaje FROM anon, authenticated;/);
  assert.match(s, /REVOKE ALL ON SEQUENCE public\.paradas_viaje_id_seq FROM anon, authenticated;/);
  assert.match(s, /has_table_privilege\('service_role', 'public\.paradas_viaje', 'UPDATE'\)/);
  assert.doesNotMatch(s, /\bGRANT\b|\bDELETE FROM\b|\bTRUNCATE\b|\bDROP TABLE\b/);
  // la guarda va antes de cualquier cambio
  assert.ok(s.indexOf("$guarda$") < s.indexOf("DROP POLICY"));
});

test("S6 rollback: solo lectura y actualización exactas; nunca el alta (C5B) ni más privilegios que antes", () => {
  const s = sinComentarios(leer(S6R));
  assert.match(s, /CREATE POLICY "permitir leer paradas anon y authenticated" ON public\.paradas_viaje\s+AS PERMISSIVE\s+FOR SELECT\s+TO anon, authenticated\s+USING \(true\);/);
  assert.match(s, /CREATE POLICY "permitir actualizar paradas anon y authenticated" ON public\.paradas_viaje\s+AS PERMISSIVE\s+FOR UPDATE\s+TO anon, authenticated\s+USING \(true\)\s+WITH CHECK \(true\);/);
  assert.doesNotMatch(s, /permitir insertar paradas/);
  const grants = [...s.matchAll(/GRANT\s+([^;]+);/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
  assert.deepEqual(grants, ["SELECT, UPDATE ON TABLE public.paradas_viaje TO anon, authenticated"]);
});

test("S7: saca solo cargas y mensajes_viaje de supabase_realtime, con guarda; el rollback las vuelve a publicar", () => {
  const s = sinComentarios(leer(S7));
  assert.match(s, /ARRAY\['cargas', 'mensajes_viaje'\]/);
  assert.match(s, /ALTER PUBLICATION supabase_realtime DROP TABLE public\.%I/);
  assert.match(s, /tablas inesperadas/);
  assert.doesNotMatch(s, /\bGRANT\b|\bREVOKE\b|\bPOLICY\b|DROP PUBLICATION/);
  const r = sinComentarios(leer(S7R));
  assert.match(r, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.%I/);
  assert.doesNotMatch(r, /\bGRANT\b|\bPOLICY\b/);
});

// ── Rutas críticas: modo de autenticación propio ─────────────────────────────────────────────────────────────────────

const SECRETO = "s".repeat(40);
const req = (h = {}) => new Request("https://tila.test/api/x", { headers: h });

test("modo crítico: nunca más laxo que el general; sin definir = el general", () => {
  const casos = [
    [{}, "legacy"], [{ TILA_AUTH_MODE: "dual" }, "dual"], [{ TILA_AUTH_MODE_CRITICAS: "strict" }, "strict"],
    [{ TILA_AUTH_MODE: "dual", TILA_AUTH_MODE_CRITICAS: "strict" }, "strict"],
    [{ TILA_AUTH_MODE: "strict", TILA_AUTH_MODE_CRITICAS: "legacy" }, "strict"],
    [{ TILA_AUTH_MODE: "strict", TILA_AUTH_MODE_CRITICAS: "dual" }, "strict"],
    [{ TILA_AUTH_MODE: "dual", TILA_AUTH_MODE_CRITICAS: "basura" }, "dual"],
  ];
  for (const [env, esperado] of casos) assert.equal(modoAuthCritico(env), esperado, JSON.stringify(env));
});

test("E5b (dual + críticas strict): el header solo vale en rutas comunes; las críticas exigen sesión firmada", () => {
  const env = { TILA_AUTH_MODE: "dual", TILA_AUTH_MODE_CRITICAS: "strict", TILA_SESSION_SECRET: SECRETO };
  const soloHeader = req({ "x-user-id": CHOFER });
  assert.equal(resolverUsuario(soloHeader, { env }).userId, CHOFER);
  assert.equal(resolverUsuario(soloHeader, { ...CRITICA, env }).userId, null);
  const token = firmarSesion(CHOFER, { env });
  const conCookie = req({ cookie: `tila_sesion=${token}`, "x-user-id": OTRO_CHOFER });
  assert.equal(resolverUsuario(conCookie, { ...CRITICA, env }).userId, CHOFER); // el header de otro se ignora
  // legacy sin TILA_AUTH_MODE_CRITICAS: comportamiento idéntico al de siempre
  assert.equal(resolverUsuario(soloHeader, { ...CRITICA, env: {} }).userId, CHOFER);
});

const RUTAS_CRITICAS = [
  "app/api/admin/billetera/route.ts", "app/api/admin/cargas/estado/route.ts", "app/api/admin/cargas/liberar/route.ts",
  "app/api/admin/cargas/ocultar/route.ts", "app/api/admin/cargas/route.ts", "app/api/admin/reset-password/route.ts",
  "app/api/admin/usuarios/[id]/estado/route.ts", "app/api/admin/usuarios/[id]/route.ts", "app/api/admin/usuarios/route.ts",
  "app/api/cargas/aceptar/route.ts", "app/api/cargas/estado/route.ts", "app/api/cargas/cancelar-chofer/route.ts",
  "app/api/cargas/cancelar-cliente/route.ts", "app/api/cargas/publicar/route.ts", "app/api/cargas/republicar/route.ts",
  "app/api/cargas/evidencia/route.ts", "app/api/cargas/paradas/completar/route.ts", "app/api/admin/cargas/incidencia/reasignar/route.ts",
  "app/api/chofer/billetera/route.ts", "app/api/chofer/billetera/acreditar/route.ts", "app/api/mercadopago/crear-preferencia/route.ts",
];

test("administración, pagos, billetera y cambios de estado de viajes son rutas CRÍTICAS (todas sus lecturas de identidad)", () => {
  for (const p of RUTAS_CRITICAS) {
    const s = sinComentarios(leer(p));
    assert.match(s, /resolverUsuario\(req, CRITICA\)/, p);
    assert.doesNotMatch(s, /resolverUsuario\(req\)/, p);
  }
  // toda ruta de admin que usa el resolver es crítica (excepto el resumen de chat, solo lectura)
  const admin = archivosRutas().filter((p) => p.startsWith("app/api/admin/") && /resolverUsuario\(/.test(leer(p)));
  assert.deepEqual(admin.filter((p) => !RUTAS_CRITICAS.includes(p)), []);
});

function archivosRutas(dir = join(RAIZ, "app/api")) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? archivosRutas(p) : n === "route.ts" ? [relative(RAIZ, p).split(sep).join("/")] : [];
  });
}
