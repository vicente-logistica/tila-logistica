import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { motivoBloqueoCuenta, cuentaSuspendida } from "./estadoCuenta.ts";
import { registrarAuditoria } from "./auditoria.ts";
import { procesarPatchEstadoChofer } from "./estadoChofer.ts";
import { procesarMiDocumentacion, urlReferencia } from "./archivosPrivados.ts";
import { procesarEvidenciasAdmin } from "./adminArchivos.ts";
import { procesarMisVehiculos } from "./vehiculosServidor.ts";
import { crearDb } from "./empresas/dbFalsa.testutil.mjs";

/**
 * Revisión final de seguridad (pre-fase 5): identidad de TODAS las rutas, cuentas suspendidas con sesiones viejas,
 * cliente suspendido (historial y cancelación con sesión firmada y auditoría), firma solo de archivos del dueño, S4 y S5.
 */

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const BASE = "https://proyecto.supabase.co";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function rutas(dir = join(RAIZ, "app/api")) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? rutas(p) : n === "route.ts" ? [relative(RAIZ, p).split(sep).join("/")] : [];
  });
}

// ── Identidad ────────────────────────────────────────────────────────────────────────────────────────────────────────

test("ninguna ruta lee el header x-user-id crudo: todas pasan por resolverUsuario (TILA_AUTH_MODE) o por sesión estricta", () => {
  const crudas = rutas().filter((p) => /headers\.get\(\s*["']x-user-id["']\s*\)/.test(sinComentarios(leer(p))));
  assert.deepEqual(crudas, []);
});

/** Rutas SIN identidad de usuario, a propósito (altas, login, webhook firmado, datos públicos, vista con token). */
const RUTAS_PUBLICAS = [
  "app/api/auth/login/route.ts", "app/api/auth/logout/route.ts",
  "app/api/usuarios/registro-cliente/route.ts", "app/api/usuarios/registro-chofer-usuario/route.ts",
  "app/api/mercadopago/webhook/route.ts", "app/api/distancia/route.ts",
  "app/api/empresas/modulo/route.ts", "app/api/empresas/registro-dadora/route.ts", "app/api/empresas/registro-transportista/route.ts",
  "app/api/empresas/invitaciones/ver/route.ts", "app/api/empresas/invitaciones/registro/route.ts",
  // Solicitud pública de eliminación (Google Play): identidad = email + contraseña, límites HMAC y campo trampa.
  "app/api/cuenta/eliminacion/web/route.ts",
];

test("toda ruta tiene identidad (resolverUsuario, requerirSesion o la sesión de empresas) salvo las públicas conocidas", () => {
  const identidad = /resolverUsuario\(|requerirSesion\(|sesionOResponder\(|identidadAdminComisiones\(/;
  const sin = rutas().filter((p) => !identidad.test(sinComentarios(leer(p)))).sort();
  assert.deepEqual(sin, [...RUTAS_PUBLICAS].sort());
  // el webhook de pagos verifica la firma de Mercado Pago
  assert.match(leer("app/api/mercadopago/webhook/route.ts"), /x-signature/);
});

// ── Estado de cuenta ─────────────────────────────────────────────────────────────────────────────────────────────────

test("regla de estado: lo NUEVO exige cuenta habilitada; lo EN CURSO solo bloquea cuentas eliminadas", () => {
  const ch = (estado, extra = {}) => ({ rol: "chofer", eliminado: false, estado_aprobacion: estado, ...extra });
  const cl = (estado, extra = {}) => ({ rol: "cliente", eliminado: false, estado_aprobacion: estado, ...extra });
  assert.equal(motivoBloqueoCuenta(ch("aprobado"), "nueva"), null);
  for (const e of ["suspendido", "pendiente", "rechazado", null]) assert.ok(motivoBloqueoCuenta(ch(e), "nueva"), `chofer ${e}`);
  assert.equal(motivoBloqueoCuenta(ch("suspendido"), "en_curso"), null, "termina el viaje que ya tenía");
  assert.equal(motivoBloqueoCuenta(cl("pendiente"), "nueva"), null);
  assert.equal(motivoBloqueoCuenta(cl("rechazado"), "nueva"), null, "cliente rechazado: sin cambios");
  assert.ok(motivoBloqueoCuenta(cl("suspendido"), "nueva"));
  assert.equal(motivoBloqueoCuenta(cl("suspendido"), "en_curso"), null);
  for (const op of ["nueva", "en_curso"]) {
    assert.ok(motivoBloqueoCuenta(ch("aprobado", { eliminado: true }), op));
    assert.ok(motivoBloqueoCuenta(cl("pendiente", { eliminado: true }), op));
    assert.ok(motivoBloqueoCuenta(null, op));
  }
  assert.equal(cuentaSuspendida(cl("suspendido")), true);
  assert.equal(cuentaSuspendida(cl("pendiente")), false);
});

test("rutas de operación: cada una aplica la regla con el tipo correcto y lee el estado en la base", () => {
  const casos = {
    "app/api/cargas/aceptar/route.ts": "nueva",
    "app/api/cargas/disponibles/route.ts": "nueva",
    "app/api/cargas/estado/route.ts": "en_curso",
    "app/api/cargas/gps/route.ts": "en_curso",
    "app/api/cargas/evidencia/route.ts": "en_curso",
    "app/api/cargas/cancelar-chofer/route.ts": "en_curso",
    "app/api/chofer/billetera/acreditar/route.ts": "en_curso",
    "app/api/cargas/cancelar-cliente/route.ts": "en_curso",
    "app/api/cargas/historial-cliente/route.ts": "en_curso",
  };
  for (const [p, op] of Object.entries(casos)) {
    const src = leer(p);
    assert.match(src, new RegExp(`motivoBloqueoCuenta\\(usuario, "${op}"\\)`), p);
    assert.match(src, /select\("id, rol, eliminado, estado_aprobacion"\)/, p);
  }
  // nuevas operaciones del cliente (ya cubiertas por la revisión anterior)
  for (const p of ["app/lib/publicarCargaServidor.ts", "app/api/cargas/republicar/route.ts", "app/api/tarifas/cotizar/route.ts",
    "app/api/mercadopago/crear-preferencia/route.ts"]) {
    assert.match(leer(p), /motivoBloqueoCuenta\(usuario, "nueva"\)/, p);
  }
});

test("chofer suspendido con una sesión vieja: no se pone EN LÍNEA, pero sí puede pasar a fuera de línea y reportar batería", async () => {
  const filas = { "ch-s": { id: "ch-s", rol: "chofer", eliminado: false, estado_aprobacion: "suspendido" } };
  const updates = [];
  const db = {
    from() {
      const q = {
        select() { return q; }, eq(_c, v) { q.id = v; return q; },
        maybeSingle: async () => ({ data: filas[q.id] ?? null, error: null }),
        update(v) { return { eq: async () => { updates.push(v); return { error: null }; } }; },
      };
      return q;
    },
  };
  assert.equal((await procesarPatchEstadoChofer(db, "ch-s", { online: true })).status, 403);
  assert.equal(updates.length, 0);
  assert.equal((await procesarPatchEstadoChofer(db, "ch-s", { online: false, bateria_nivel: 40 })).status, 200);
  assert.deepEqual(updates, [{ online: false, bateria_nivel: 40 }]);
});

test("cliente suspendido: historial y cancelación SOLO con sesión firmada de su cuenta y con auditoría; nunca crea operaciones", () => {
  for (const [p, accion] of [["app/api/cargas/cancelar-cliente/route.ts", "cancelar_carga"], ["app/api/cargas/historial-cliente/route.ts", "ver_historial"]]) {
    const src = leer(p);
    assert.match(src, /requerirSesion\(req\)/, p);
    assert.match(src, /sesion\.userId !== String\(userId\)/, `${p}: la sesión debe ser de ESA cuenta`);
    assert.match(src, new RegExp(`accion: "${accion}"`), p);
    assert.match(src, /cuentaSuspendida\(usuario\)/, p);
  }
  // la auditoría de la cancelación va DESPUÉS de cancelar con éxito
  const c = leer("app/api/cargas/cancelar-cliente/route.ts");
  assert.ok(c.indexOf("registrarAuditoria(") > c.indexOf('.from("cargas").update(upd)'));
});

test("auditoría: inserta en auditoria_operaciones; sin la tabla deja una línea en los logs y NO interrumpe", async () => {
  const db = crearDb({ auditoria_operaciones: [] });
  const ok = await registrarAuditoria(db, { usuario_id: uid(1), rol: "cliente", accion: "cancelar_carga", recurso: "carga:9" }, new Date("2026-10-11T00:00:00Z"));
  assert.equal(ok, true);
  assert.equal(db.T.auditoria_operaciones[0].accion, "cancelar_carga");
  assert.equal(db.T.auditoria_operaciones[0].created_at, "2026-10-11T00:00:00.000Z");
  const avisos = [];
  const orig = console.warn;
  console.warn = (...a) => avisos.push(a.join(" "));
  try {
    assert.equal(await registrarAuditoria(crearDb({}), { usuario_id: uid(1), rol: "cliente", accion: "ver_historial" }), false);
  } finally { console.warn = orig; }
  assert.match(avisos[0], /^\[auditoria\] \{.*"accion":"ver_historial"/);
});

// ── Archivos: solo los del dueño ─────────────────────────────────────────────────────────────────────────────────────

function almacen() {
  const log = [];
  return {
    log,
    async firmarLecturas(bucket, rutas) { log.push({ bucket, rutas }); return new Map(rutas.map((r) => [r, `${BASE}/firmada/${bucket}/${r}`])); },
    async firmarSubida() { return { token: "t" }; },
  };
}
const A = uid(1), B = uid(2);
const ref = (bucket, ruta) => urlReferencia(BASE, bucket, ruta);

test("firma: una referencia guardada que apunta al archivo de OTRO chofer no se firma NI se devuelve cruda", async () => {
  const al = almacen();
  const db = crearDb({
    usuarios: [{ id: A, rol: "chofer", eliminado: false }],
    documentacion_chofer: [
      { chofer_id: A, tipo: "dni_frente", url: ref("documentacion-choferes", `${A}/dni_frente.jpg`) },
      { chofer_id: A, tipo: "licencia", url: ref("documentacion-choferes", `${B}/licencia.jpg`) },   // fila vieja ajena
    ],
    vehiculos: [{ id: 1, chofer_id: A, created_at: "1", cedula_verde_url: ref("vehiculos", `${B}/cedula_verde.pdf`), seguro_url: ref("documentacion-choferes", `${A}/seguro.pdf`) }],
  });
  const d = await procesarMiDocumentacion(db, al, BASE, A);
  const porTipo = Object.fromEntries(d.body.documentos.map((x) => [x.tipo, x.url]));
  assert.match(porTipo.dni_frente, /\/firmada\//);
  assert.equal(porTipo.licencia, null);
  const v = await procesarMisVehiculos(db, A, { almacen: al, base: BASE });
  assert.equal(v.body.vehiculos[0].cedula_verde_url, null);
  assert.match(v.body.vehiculos[0].seguro_url, /\/firmada\//);
  assert.ok(!al.log.some((x) => x.rutas.some((r) => r.startsWith(B))), "nunca se pidió firmar un archivo ajeno");
});

test("firma (admin): la foto de una evidencia solo se firma si es de ESA carga", async () => {
  const al = almacen();
  const db = crearDb({
    usuarios: [{ id: A, rol: "admin", eliminado: false }],
    viaje_evidencias: [
      { id: 1, carga_id: 7, created_at: "1", foto_url: ref("documentacion-choferes", "evidencias/7/carga_1.jpg") },
      { id: 2, carga_id: 7, created_at: "2", foto_url: ref("documentacion-choferes", `${B}/dni_frente.jpg`) },
      { id: 3, carga_id: 7, created_at: "3", foto_url: ref("documentacion-choferes", "evidencias/8/carga_1.jpg") },
    ],
  });
  const r = await procesarEvidenciasAdmin(db, al, BASE, A, 7);
  assert.deepEqual(r.body.evidencias.map((x) => x.foto_url === null ? null : "firmada"), ["firmada", null, null]);
});

// ── S4 y S5 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

test("S4: cierra lectura y alta anónimas de viaje_evidencias con guarda; el rollback recrea SOLO la lectura exacta", () => {
  const m = leer("supabase/migrations/20261011_cerrar_acceso_anon_viaje_evidencias.sql");
  assert.match(m, /AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY\['public'\]::name\[\] AND qual = 'true'/);
  assert.match(m, /DROP POLICY IF EXISTS "viaje_evidencias_select" ON public\.viaje_evidencias;/);
  assert.match(m, /DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public\.viaje_evidencias;/);
  assert.match(m, /REVOKE ALL ON TABLE public\.viaje_evidencias FROM anon, authenticated;/);
  assert.match(m, /NOT has_table_privilege\('service_role', 'public\.viaje_evidencias', 'INSERT'\)/);
  assert.doesNotMatch(m, /DELETE FROM|TRUNCATE|DROP TABLE/);
  const r = leer("supabase/rollbacks/20261011_cerrar_acceso_anon_viaje_evidencias.rollback.sql");
  assert.match(r, /CREATE POLICY "viaje_evidencias_select" ON public\.viaje_evidencias\s+AS PERMISSIVE\s+FOR SELECT\s+TO public\s+USING \(true\);/);
  assert.doesNotMatch(sinSql(r), /viaje_evidencias_insert"? ON|FOR INSERT|GRANT ALL|GRANT INSERT/);
  // el único GRANT es exactamente SELECT a anon y authenticated
  assert.deepEqual(sinSql(r).match(/^s*GRANT [^;]+;/gm)?.map((x) => x.trim()), ["GRANT SELECT ON TABLE public.viaje_evidencias TO anon, authenticated;"]);
  // ningún código del navegador lee evidencias
  assert.match(leer("app/admin/page.tsx"), /leerEvidenciasAdmin\(/);
});

/** SQL sin comentarios de línea. */
function sinSql(s) { return s.replace(/^\s*--.*$/gm, ""); }

test("S5: auditoría solo para service_role (RLS sin policies) y el rollback no borra filas", () => {
  const m = leer("supabase/migrations/20261011_auditoria_operaciones.sql");
  assert.match(m, /CREATE TABLE IF NOT EXISTS public\.auditoria_operaciones/);
  assert.match(m, /ALTER TABLE public\.auditoria_operaciones ENABLE ROW LEVEL SECURITY;/);
  assert.match(m, /REVOKE ALL ON TABLE public\.auditoria_operaciones FROM anon, authenticated;/);
  assert.doesNotMatch(sinSql(m), /CREATE POLICY|GRANT [A-Z, ]+ TO (anon|authenticated|public)/);
  const r = leer("supabase/rollbacks/20261011_auditoria_operaciones.rollback.sql");
  assert.match(r, /IF n > 0 THEN\s+RAISE EXCEPTION 'Rollback S5 ABORTADO/);
  // las columnas que escribe el código existen en la tabla
  for (const c of ["usuario_id", "rol", "accion", "recurso", "estado_cuenta", "fuente_sesion", "detalle", "created_at"]) {
    assert.match(m, new RegExp(`\\n  ${c}\\s`), c);
    assert.match(leer("app/lib/auditoria.ts"), new RegExp(`${c}:`), c);
  }
});
