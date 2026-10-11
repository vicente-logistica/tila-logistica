import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  refDesdeUrl, urlReferencia, firmarReferencias, procesarSubidaArchivoChofer, procesarSubidaEvidencia, esReferenciaEvidencia,
  procesarMiDocumentacion, extensionSegura,
} from "./archivosPrivados.ts";
import { procesarDocumentacionChoferAdmin, procesarEvidenciasAdmin } from "./adminArchivos.ts";
import { procesarMisVehiculos } from "./vehiculosServidor.ts";
import { autorizarEmpresa, misEmpresas } from "./empresas/autorizarEmpresa.ts";
import { suspenderEmpresasDeTitular } from "./empresas/adminEmpresas.ts";
import { crearDb } from "./empresas/dbFalsa.testutil.mjs";

/**
 * Cierre definitivo (pre-fase 5): archivos privados con lecturas y subidas FIRMADAS, sin alternativa anónima;
 * cliente suspendido; titular suspendido → empresa suspendida operativamente; migraciones S1–S3 y sus rollbacks.
 */

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = resolve(AQUI, "../..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");
const BASE = "https://proyecto.supabase.co";
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = { chofer: uid(1), otroChofer: uid(2), cliente: uid(3), admin: uid(4), titular: uid(5), desp: uid(6), titular2: uid(7) };
const E = { T: uid(101), P: uid(102), OTRA: uid(103) };
const ref = (bucket, ruta) => urlReferencia(BASE, bucket, ruta);

/** Doble de Storage: registra lo que se firma; `fallar` simula un error de firma. */
function almacenFalso({ fallar = false } = {}) {
  const log = [];
  return {
    log,
    async firmarLecturas(bucket, rutas, seg) {
      log.push({ op: "leer", bucket, rutas, seg });
      if (fallar) throw new Error("falla");
      return new Map(rutas.map((r) => [r, `${BASE}/storage/v1/object/sign/${bucket}/${r}?token=T&exp=${seg}`]));
    },
    async firmarSubida(bucket, ruta, reemplazar) {
      log.push({ op: "subir", bucket, ruta, reemplazar });
      return fallar ? null : { token: `tok-${ruta}` };
    },
  };
}

function escenario(opciones = {}) {
  const u = (id, rol, extra = {}) => ({ id, rol, eliminado: false, estado_aprobacion: rol === "chofer" ? "aprobado" : "pendiente", vehiculo_activo_id: null, ...extra });
  return crearDb({
    usuarios: [
      u(U.chofer, "chofer"), u(U.otroChofer, "chofer"), u(U.cliente, "cliente"), u(U.admin, "admin"),
      u(U.titular, "empresa"), u(U.desp, "empresa"), u(U.titular2, "empresa"),
    ],
    documentacion_chofer: [
      { chofer_id: U.chofer, tipo: "dni_frente", url: ref("documentacion-choferes", `${U.chofer}/dni_frente.jpg`) },
      { chofer_id: U.chofer, tipo: "antecedentes_codigo", url: "ABC-123" },
      { chofer_id: U.chofer, tipo: "licencia", url: "https://otro-host.com/x.jpg" },
      { chofer_id: U.otroChofer, tipo: "dni_frente", url: ref("documentacion-choferes", `${U.otroChofer}/dni_frente.jpg`) },
    ],
    vehiculos: [
      { id: 11, chofer_id: U.chofer, marca: "M", modelo: "X", patente: "AA1", tipo_vehiculo: "Utilitario", created_at: "2026-01-01",
        cedula_verde_url: ref("documentacion-choferes", `${U.chofer}/cedula_verde.pdf`), seguro_url: null, vtv_rto_url: null, foto_vehiculo_url: null },
    ],
    cargas: [
      { id: 50, chofer_id: U.chofer, cliente_id: U.cliente, estado: "En ruta" },
      { id: 51, chofer_id: U.chofer, cliente_id: U.cliente, estado: "Viaje finalizado" },
      { id: 52, chofer_id: U.otroChofer, cliente_id: U.cliente, estado: "En ruta" },
    ],
    viaje_evidencias: [
      { id: 1, carga_id: 50, evento: "carga_retirada", foto_url: ref("documentacion-choferes", "evidencias/50/carga_1.jpg"), created_at: "1" },
      { id: 2, carga_id: 50, evento: "en_ruta", foto_url: null, created_at: "2" },
      { id: 3, carga_id: 52, evento: "en_ruta", foto_url: ref("documentacion-choferes", "evidencias/52/carga_2.jpg"), created_at: "3" },
    ],
    empresas: [
      { id: E.T, tipo: "transportista", cuit: "1", razon_social: "T", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
      { id: E.P, tipo: "transportista", cuit: "2", razon_social: "P", estado_verificacion: "pendiente", politica_aceptacion: "ambos" },
      { id: E.OTRA, tipo: "transportista", cuit: "3", razon_social: "O", estado_verificacion: "aprobada", politica_aceptacion: "ambos" },
    ],
    empresa_miembros: [
      { id: "1", empresa_id: E.T, usuario_id: U.titular, roles: ["titular"], estado: "activo" },
      { id: "2", empresa_id: E.T, usuario_id: U.desp, roles: ["despachante"], estado: "activo" },
      { id: "3", empresa_id: E.P, usuario_id: U.titular, roles: ["titular"], estado: "activo" },
      { id: "4", empresa_id: E.OTRA, usuario_id: U.titular2, roles: ["titular"], estado: "activo" },
      { id: "5", empresa_id: E.OTRA, usuario_id: U.titular, roles: ["despachante"], estado: "activo" },
    ],
  }, opciones);
}

// ── Referencias ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("referencias: solo URLs de Storage de ESTE proyecto, de un bucket privado y con rutas sanas", () => {
  assert.deepEqual(refDesdeUrl(ref("vehiculos", "a/b.jpg"), BASE), { bucket: "vehiculos", ruta: "a/b.jpg" });
  assert.equal(refDesdeUrl("https://otro.supabase.co/storage/v1/object/public/vehiculos/a.jpg", BASE), null, "otro host");
  assert.equal(refDesdeUrl(`${BASE}/storage/v1/object/public/documentacion-empresas/a.pdf`, BASE), null, "otro bucket");
  assert.equal(refDesdeUrl(`${BASE}/storage/v1/object/public/vehiculos/a/../b.jpg`, BASE), null, "..");
  assert.equal(refDesdeUrl(`${BASE}/storage/v1/object/public/vehiculos/a/%2e%2e/b.jpg`, BASE), null, ".. codificado");
  assert.equal(refDesdeUrl(`${BASE}/storage/v1/object/sign/vehiculos/a.jpg`, BASE), null);
  assert.equal(refDesdeUrl("no es url", BASE), null);
  assert.equal(extensionSegura("PDF"), "pdf");
  assert.equal(extensionSegura("p/h../x"), "bin");
  assert.equal(extensionSegura("", "jpg"), "jpg");
});

test("firma: referencias → URLs firmadas de 10 min; lo demás intacto; si la firma falla queda la referencia (presencia)", async () => {
  const a = almacenFalso();
  const r1 = ref("vehiculos", "x/1.jpg");
  const m = await firmarReferencias(a, BASE, [r1, "ABC-123", null]);
  assert.match(m.get(r1), /\/object\/sign\/vehiculos\/x\/1\.jpg\?token=T&exp=600$/);
  assert.equal(m.get("ABC-123"), "ABC-123");
  const f = await firmarReferencias(almacenFalso({ fallar: true }), BASE, [r1]);
  assert.equal(f.get(r1), r1);
});

// ── Subidas firmadas ─────────────────────────────────────────────────────────────────────────────────────────────────

test("subida de documentos: ruta fijada por el SERVIDOR ({chofer de la sesión}/{tipo}.{ext}), reemplaza, solo choferes", async () => {
  const a = almacenFalso();
  const r = await procesarSubidaArchivoChofer(escenario(), a, BASE, U.chofer, { tipo: "dni_frente", bucket: "documentacion-choferes", ext: "JPG", chofer_id: U.otroChofer, ruta: "x/y" });
  assert.equal(r.status, 200);
  assert.equal(r.body.ruta, `${U.chofer}/dni_frente.jpg`);
  assert.equal(r.body.referencia, ref("documentacion-choferes", `${U.chofer}/dni_frente.jpg`));
  assert.deepEqual(a.log, [{ op: "subir", bucket: "documentacion-choferes", ruta: `${U.chofer}/dni_frente.jpg`, reemplazar: true }]);
  const db = escenario();
  assert.equal((await procesarSubidaArchivoChofer(db, a, BASE, U.chofer, { tipo: "antecedentes_codigo", bucket: "vehiculos" })).status, 400);
  assert.equal((await procesarSubidaArchivoChofer(db, a, BASE, U.chofer, { tipo: "dni_frente", bucket: "documentacion-empresas" })).status, 400);
  assert.equal((await procesarSubidaArchivoChofer(db, a, BASE, U.cliente, { tipo: "dni_frente", bucket: "vehiculos" })).status, 403);
  assert.equal((await procesarSubidaArchivoChofer(db, a, BASE, "x", { tipo: "dni_frente", bucket: "vehiculos" })).status, 401);
  assert.equal((await procesarSubidaArchivoChofer(db, almacenFalso({ fallar: true }), BASE, U.chofer, { tipo: "seguro", bucket: "vehiculos" })).status, 500);
});

test("subida de evidencias: solo el chofer ASIGNADO, en estado operativo, sin reemplazar; la foto debe ser de ESA carga", async () => {
  const a = almacenFalso();
  const r = await procesarSubidaEvidencia(escenario(), a, BASE, U.chofer, { carga_id: 50, prefijo: "carga", ext: "png" }, 1234);
  assert.equal(r.status, 200);
  assert.equal(r.body.ruta, "evidencias/50/carga_1234.png");
  assert.equal(a.log[0].reemplazar, false);
  assert.equal((await procesarSubidaEvidencia(escenario(), a, BASE, U.otroChofer, { carga_id: 50, prefijo: "carga" })).status, 403);
  assert.equal((await procesarSubidaEvidencia(escenario(), a, BASE, U.chofer, { carga_id: 51, prefijo: "carga" })).status, 409);
  assert.equal((await procesarSubidaEvidencia(escenario(), a, BASE, U.chofer, { carga_id: 999, prefijo: "carga" })).status, 404);
  assert.equal((await procesarSubidaEvidencia(escenario(), a, BASE, U.chofer, { carga_id: 50, prefijo: "../x" })).status, 400);
  assert.equal((await procesarSubidaEvidencia(escenario(), a, BASE, U.cliente, { carga_id: 50, prefijo: "carga" })).status, 403);
  assert.ok(esReferenciaEvidencia(ref("documentacion-choferes", "evidencias/50/carga_1.jpg"), BASE, 50));
  assert.ok(!esReferenciaEvidencia(ref("documentacion-choferes", "evidencias/52/carga_1.jpg"), BASE, 50), "otra carga");
  assert.ok(!esReferenciaEvidencia(ref("documentacion-choferes", `${U.chofer}/dni_frente.jpg`), BASE, 50), "un documento");
  assert.ok(!esReferenciaEvidencia("https://evil.example/evidencias/50/x.jpg", BASE, 50));
  const ruta = leer("app/api/cargas/evidencia/route.ts");
  assert.match(ruta, /if \(esReferenciaEvidencia\(body\.foto_url, baseStorage\(\), Number\(carga_id\)\)\) payload\.foto_url = body\.foto_url;/);
  assert.doesNotMatch(ruta, /if \(body\.foto_url\)\s+payload\.foto_url/);
});

// ── Lecturas firmadas ────────────────────────────────────────────────────────────────────────────────────────────────

test("documentación propia: solo la del chofer de la sesión, firmada; el código de antecedentes no se toca", async () => {
  const r = await procesarMiDocumentacion(escenario(), almacenFalso(), BASE, U.chofer);
  assert.equal(r.status, 200);
  assert.equal(r.body.usuario_id, U.chofer);
  const porTipo = Object.fromEntries(r.body.documentos.map((d) => [d.tipo, d.url]));
  assert.deepEqual(Object.keys(porTipo).sort(), ["antecedentes_codigo", "dni_frente", "licencia"]);
  assert.match(porTipo.dni_frente, /\/object\/sign\//);
  assert.equal(porTipo.antecedentes_codigo, "ABC-123");
  assert.equal(porTipo.licencia, "https://otro-host.com/x.jpg", "lo que no es referencia no se firma");
  assert.ok(!JSON.stringify(r.body).includes(U.otroChofer));
  assert.equal((await procesarMiDocumentacion(escenario(), almacenFalso(), BASE, U.cliente)).status, 403);
  assert.equal((await procesarMiDocumentacion(escenario(), almacenFalso(), BASE, "x")).status, 401);
});

test("vehículos del chofer: los documentos salen firmados", async () => {
  const r = await procesarMisVehiculos(escenario(), U.chofer, { almacen: almacenFalso(), base: BASE });
  assert.match(r.body.vehiculos[0].cedula_verde_url, /\/object\/sign\/documentacion-choferes\//);
  assert.equal(r.body.vehiculos[0].seguro_url, null);
});

test("admin: documentación y evidencias firmadas, solo para cuentas admin", async () => {
  const d = await procesarDocumentacionChoferAdmin(escenario(), almacenFalso(), BASE, U.admin, U.otroChofer);
  assert.equal(d.status, 200);
  assert.match(d.body.documentos[0].url, new RegExp(`/object/sign/documentacion-choferes/${U.otroChofer}/`));
  const ev = await procesarEvidenciasAdmin(escenario(), almacenFalso(), BASE, U.admin, "50");
  assert.deepEqual(ev.body.evidencias.map((x) => x.id), [1, 2]);
  assert.match(ev.body.evidencias[0].foto_url, /\/object\/sign\//);
  assert.equal(ev.body.evidencias[1].foto_url, null);
  for (const quien of [U.chofer, U.cliente, U.titular]) {
    assert.equal((await procesarDocumentacionChoferAdmin(escenario(), almacenFalso(), BASE, quien, U.chofer)).status, 403);
    assert.equal((await procesarEvidenciasAdmin(escenario(), almacenFalso(), BASE, quien, 50)).status, 403);
  }
  assert.equal((await procesarDocumentacionChoferAdmin(escenario(), almacenFalso(), BASE, U.admin, "x")).status, 400);
  assert.equal((await procesarEvidenciasAdmin(escenario(), almacenFalso(), BASE, U.admin, "abc")).status, 400);
});

test("rutas nuevas: sesión firmada ESTRICTA; solo la subida de documentos admite la sesión de alta; nunca x-user-id", () => {
  const sin = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const rutas = {
    "app/api/chofer/archivos/subida/route.ts": /requerirSesion\(req, process\.env, \{ permitirAlcanceRegistro: true \}\)/,
    "app/api/cargas/evidencia/subida/route.ts": /requerirSesion\(req\)/,
    "app/api/admin/choferes/[id]/documentacion/route.ts": /requerirSesion\(req\)/,
    "app/api/admin/evidencias/route.ts": /requerirSesion\(req\)/,
  };
  for (const [p, re] of Object.entries(rutas)) {
    const src = sin(leer(p));
    assert.match(src, re, p);
    assert.doesNotMatch(src, /x-user-id|resolverUsuario/, p);
  }
  const doc = sin(leer("app/api/chofer/documentacion/route.ts"));
  const get = doc.slice(doc.indexOf("export async function GET"), doc.indexOf("export async function POST"));
  assert.match(get, /requerirSesion\(req\)/);
  assert.doesNotMatch(get, /x-user-id|resolverUsuario|permitirAlcanceRegistro/);
});

test("navegador: las subidas piden token al servidor (uploadToSignedUrl) y guardan la referencia que devuelve", () => {
  const v = leer("app/lib/vehiculos.ts");
  assert.match(v, /fetch\("\/api\/chofer\/archivos\/subida"/);
  assert.match(v, /uploadToSignedUrl\(subida\.ruta, subida\.token, archivo\)/);
  assert.match(v, /const url = subida\.referencia as string;/);
  const va = leer("app/viaje-activo/page.tsx");
  assert.match(va, /fetch\("\/api\/cargas\/evidencia\/subida"/);
  assert.match(va, /uploadToSignedUrl\(subida\.ruta, subida\.token, file\)/);
});

// ── Decisiones de negocio ────────────────────────────────────────────────────────────────────────────────────────────

test("cliente suspendido: no inicia sesión ni cotiza, paga, publica ni republica", () => {
  assert.match(leer("app/api/auth/login/route.ts"), /usuario\.rol === "cliente" && usuario\.estado_aprobacion === "suspendido"/);
  for (const p of ["app/api/tarifas/cotizar/route.ts", "app/api/mercadopago/crear-preferencia/route.ts"]) {
    const src = leer(p);
    assert.match(src, /select\("id, rol, eliminado, estado_aprobacion"\)/, p);
    // regla central (estadoCuenta.ts): suspendido, bloqueado o eliminado no opera (cierre 2026-10-11)
    assert.match(src, /motivoBloqueoCuenta\(usuario, "nueva"\)/, p);
  }
  assert.match(leer("app/lib/publicarCargaServidor.ts"), /motivoBloqueoCuenta\(usuario, "nueva"\)/);
  assert.match(leer("app/api/cargas/republicar/route.ts"), /motivoBloqueoCuenta\(usuario, "nueva"\)/);
});

test("titular suspendido: sus empresas APROBADAS pasan a suspendida (no las pendientes ni ajenas); nada se borra", async () => {
  const db = escenario();
  const r = await suspenderEmpresasDeTitular(db, U.titular, U.admin, "suspender", new Date("2026-10-10T00:00:00Z"));
  assert.deepEqual(r, { ok: true, empresas: [E.T] });
  const T = db.T.empresas.find((x) => x.id === E.T);
  assert.equal(T.estado_verificacion, "suspendida");
  assert.match(T.motivo_verificacion, /titular/);
  assert.equal(T.verificada_por, U.admin);
  assert.equal(db.T.empresas.find((x) => x.id === E.P).estado_verificacion, "pendiente");
  assert.equal(db.T.empresas.find((x) => x.id === E.OTRA).estado_verificacion, "aprobada", "ahí es despachante, no titular");
  assert.ok(!db.log.some((x) => x.op === "delete"));
  assert.equal(db.T.empresa_miembros.length, 5);
  // otras acciones no suspenden; tolera tablas inexistentes
  assert.deepEqual(await suspenderEmpresasDeTitular(escenario(), U.titular, U.admin, "reactivar"), { ok: true, empresas: [] });
  assert.equal((await suspenderEmpresasDeTitular(escenario({ fallarEn: new Set(["empresa_miembros"]) }), U.titular, U.admin, "eliminar")).ok, false);
  const ruta = leer("app/api/admin/usuarios/[id]/estado/route.ts");
  assert.match(ruta, /await suspenderEmpresasDeTitular\(supabaseAdmin, targetId, String\(caller\.id\), accion\)/);
  assert.ok(ruta.indexOf("suspenderEmpresasDeTitular(supabaseAdmin") > ruta.indexOf('.from("usuarios")\n    .update(updateData)'));
});

test("titular suspendido: la empresa queda en SOLO LECTURA para todos sus miembros aunque su estado guardado no cambie", async () => {
  for (const estado of ["suspendido", "rechazado"]) {
    const db = escenario();
    db.T.usuarios.find((x) => x.id === U.titular).estado_aprobacion = estado;
    const desp = await autorizarEmpresa(db, U.desp, E.T, "despachar");
    assert.equal(desp.status, 403, estado);
    assert.equal((await autorizarEmpresa(db, U.desp, E.T, "ver_empresa")).ok, true, "lectura sí");
    const mias = await misEmpresas(db, U.desp);
    assert.equal(mias.empresas[0].estado_verificacion, "suspendida");
    assert.ok(!mias.empresas[0].permisos.includes("despachar"));
  }
  const db = escenario();
  db.T.usuarios.find((x) => x.id === U.titular).eliminado = true;
  assert.equal((await autorizarEmpresa(db, U.desp, E.T, "despachar")).status, 403, "titular eliminado");
  // titular en regla → nada cambia
  assert.equal((await autorizarEmpresa(escenario(), U.desp, E.T, "despachar")).ok, true);
  // la empresa ajena (otro titular en regla) no se ve afectada
  const db2 = escenario();
  db2.T.usuarios.find((x) => x.id === U.titular).estado_aprobacion = "suspendido";
  assert.equal((await autorizarEmpresa(db2, U.titular2, E.OTRA, "despachar")).ok, true);
});

// ── Migraciones ──────────────────────────────────────────────────────────────────────────────────────────────────────

const MIG = "supabase/migrations/";
const RB = "supabase/rollbacks/";

test("S1/S2: cierran la lectura anon con guarda y verificación; el rollback recrea la policy EXACTA y solo SELECT", () => {
  for (const [nombre, tabla, policy] of [
    ["20261010_cerrar_lectura_anon_vehiculos", "vehiculos", "vehiculos_select_anon"],
    ["20261010_cerrar_lectura_anon_documentacion_chofer", "documentacion_chofer", "documentacion_chofer_select_anon"],
  ]) {
    const m = leer(`${MIG}${nombre}.sql`);
    assert.match(m, /^BEGIN;$/m);
    assert.match(m, /^COMMIT;$/m);
    assert.match(m, new RegExp(`policyname = '${policy}'\\s+AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY\\['anon'\\]::name\\[\\] AND qual = 'true'`));
    assert.match(m, new RegExp(`DROP POLICY IF EXISTS "${policy}" ON public\\.${tabla};`));
    assert.match(m, new RegExp(`REVOKE ALL ON TABLE public\\.${tabla} FROM anon, authenticated;`));
    assert.match(m, new RegExp(`NOT has_table_privilege\\('service_role', 'public\\.${tabla}', 'SELECT'\\)`));
    assert.doesNotMatch(m, /\b(DELETE FROM|TRUNCATE|DROP TABLE|ALTER TABLE)\b/);
    const r = leer(`${RB}${nombre}.rollback.sql`);
    assert.match(r, new RegExp(`CREATE POLICY "${policy}" ON public\\.${tabla}\\s+AS PERMISSIVE\\s+FOR SELECT\\s+TO anon\\s+USING \\(true\\);`));
    assert.match(r, new RegExp(`GRANT SELECT ON TABLE public\\.${tabla} TO anon;`));
    assert.doesNotMatch(r, /GRANT ALL|TO authenticated|TO public/i, "el rollback no amplía permisos");
  }
});

test("S3: buckets privados y sin las 6 policies; no borra archivos ni toca otros buckets; rollback exacto", () => {
  const m = leer(`${MIG}20261010_buckets_privados_choferes_vehiculos.sql`);
  assert.match(m, /UPDATE storage\.buckets SET public = false WHERE id IN \('documentacion-choferes', 'vehiculos'\);/);
  for (const p of ["Public read documentacion choferes", "Public read vehiculos", "Public updates documentacion choferes",
    "Public updates vehiculos", "Public uploads documentacion choferes", "Public uploads vehiculos"]) {
    assert.match(m, new RegExp(`DROP POLICY IF EXISTS "${p}"\\s+ON storage\\.objects;`), p);
  }
  assert.doesNotMatch(m, /DELETE FROM|storage\.objects\s+WHERE|documentacion-empresas/);
  assert.match(m, /S3 ABORTADO: % policy\(s\) de storage\.objects con una definición inesperada/);
  const r = leer(`${RB}20261010_buckets_privados_choferes_vehiculos.rollback.sql`);
  assert.match(r, /UPDATE storage\.buckets SET public = true WHERE id IN \('documentacion-choferes', 'vehiculos'\);/);
  assert.match(r, /FOR SELECT TO anon, authenticated USING \(\(bucket_id = %L::text\)\)/);
  assert.match(r, /FOR UPDATE TO anon, authenticated USING \(\(bucket_id = %L::text\)\) WITH CHECK \(\(bucket_id = %L::text\)\)/);
  assert.match(r, /FOR INSERT TO anon, authenticated WITH CHECK \(\(bucket_id = %L::text\)\)/);
  // coincide con la foto de producción
  const foto = leer("docs/staging/sql/08-storage.sql");
  assert.match(foto, /\('documentacion-choferes', 'documentacion-choferes', true, null, null\)/);
  assert.equal((foto.match(/on storage\.objects/g) ?? []).length, 6);
});
