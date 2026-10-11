import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  procesarMisVehiculos, procesarVehiculosDeMisViajes, COLUMNAS_VEHICULO_CHOFER, COLUMNAS_VEHICULO_CLIENTE,
} from "./vehiculosServidor.ts";
import { misEmpresas, autorizarEmpresa, usuarioDeSesion } from "./empresas/autorizarEmpresa.ts";
import { procesarListarMiembros } from "./empresas/miembrosEmpresa.ts";
import { procesarEditarEmpresa } from "./empresas/gestionDadora.ts";
import { crearDb } from "./empresas/dbFalsa.testutil.mjs";

/**
 * Seguridad pre-fase 5:
 *   · lecturas de `vehiculos` por el servidor con sesión firmada (cierre de `vehiculos_select_anon`, R14–R16);
 *   · cuentas suspendidas/rechazadas (en especial la cuenta `empresa`) sin acceso al módulo de empresas ni al login.
 */

const AQUI = dirname(fileURLToPath(import.meta.url));
const APP = resolve(AQUI, "..");
const RAIZ = resolve(APP, "..");
const leer = (p) => readFileSync(join(RAIZ, p), "utf8");
// Código sin comentarios (los comentarios pueden nombrar x-user-id o módulos sin usarlos).
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = {
  choferA: uid(1), choferB: uid(2), choferC: uid(3), cliente: uid(4), otroCliente: uid(5), admin: uid(6), eliminado: uid(7),
  choferInconsistente: uid(8), titularEmpresa: uid(9), choferTitular: uid(10),
};
const E = { T: uid(101) };

function escenario(opciones = {}) {
  const u = (id, rol, extra = {}) => ({ id, rol, eliminado: false, estado_aprobacion: rol === "chofer" ? "aprobado" : "pendiente", vehiculo_activo_id: null, ...extra });
  const veh = (id, chofer_id, extra = {}) => ({
    id, chofer_id, marca: `Marca${id}`, modelo: "M", anio: 2020, patente: `AA${id}`, color: "rojo", tipo_vehiculo: "Utilitario",
    capacidad_kg: 1000, cedula_verde_url: `https://x/cedula-${id}`, seguro_url: `https://x/seguro-${id}`, seguro_vencimiento: "2027-01-01",
    vtv_rto_url: null, vtv_rto_vencimiento: null, foto_vehiculo_url: null, estado_validacion: "aprobado", motivo_rechazo: null,
    activo: true, created_at: `2026-01-0${String(id).slice(-1) || 1}T00:00:00Z`, updated_at: null, empresa_id: null, disponibilidad: null, ...extra,
  });
  return crearDb({
    usuarios: [
      u(U.choferA, "chofer", { vehiculo_activo_id: 11 }), u(U.choferB, "chofer", { vehiculo_activo_id: 21 }),
      u(U.choferC, "chofer", { vehiculo_activo_id: 31 }), u(U.cliente, "cliente"), u(U.otroCliente, "cliente"), u(U.admin, "admin"),
      u(U.eliminado, "chofer", { eliminado: true }),
      // apunta a un vehículo AJENO (dato inconsistente): no debe servir para leerlo
      u(U.choferInconsistente, "chofer", { vehiculo_activo_id: 31 }),
      u(U.titularEmpresa, "empresa"), u(U.choferTitular, "chofer"),
    ],
    vehiculos: [
      veh(11, U.choferA), veh(12, U.choferA, { activo: false }), veh(21, U.choferB), veh(31, U.choferC),
      // vehículo de EMPRESA (fase 1: chofer_id NULL + empresa_id)
      veh(91, null, { empresa_id: E.T, disponibilidad: "disponible" }),
    ],
    cargas: [
      { id: 1, cliente_id: U.cliente, chofer_id: U.choferA, oculto_cliente: false },
      { id: 2, cliente_id: U.cliente, chofer_id: U.choferA, oculto_cliente: null },
      { id: 3, cliente_id: U.cliente, chofer_id: U.choferB, oculto_cliente: true },        // oculto: no cuenta
      { id: 4, cliente_id: U.otroCliente, chofer_id: U.choferC, oculto_cliente: false },   // de otro cliente
      { id: 5, cliente_id: U.cliente, chofer_id: null, oculto_cliente: false },            // sin chofer
      { id: 6, cliente_id: U.cliente, chofer_id: U.choferInconsistente, oculto_cliente: false },
    ],
    empresas: [{ id: E.T, tipo: "transportista", cuit: "30711111119", razon_social: "T SRL", estado_verificacion: "aprobada", politica_aceptacion: "ambos" }],
    empresa_miembros: [
      { id: "m1", empresa_id: E.T, usuario_id: U.titularEmpresa, roles: ["titular"], estado: "activo", baja_at: null },
      { id: "m2", empresa_id: E.T, usuario_id: U.choferTitular, roles: ["chofer"], estado: "activo", baja_at: null },
    ],
  }, opciones);
}

// ── Vehículos: chofer ─────────────────────────────────────────────────────────────────────────────────────────────────

test("chofer: recibe SOLO sus vehículos (ni de otros choferes ni de empresa), con su vehículo activo y su id de sesión", async () => {
  const r = await procesarMisVehiculos(escenario(), U.choferA);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.vehiculos.map((v) => v.id), [11, 12]);
  assert.equal(r.body.vehiculo_activo_id, 11);
  assert.equal(r.body.usuario_id, U.choferA);
  for (const v of r.body.vehiculos) assert.equal(v.chofer_id, U.choferA);
});

test("chofer: columnas explícitas = las de antes de la fase 1; nunca empresa_id ni disponibilidad", async () => {
  const db = escenario();
  const r = await procesarMisVehiculos(db, U.choferA);
  const esperadas = COLUMNAS_VEHICULO_CHOFER.split(",").map((c) => c.trim());
  assert.deepEqual(Object.keys(r.body.vehiculos[0]).sort(), [...esperadas].sort());
  assert.ok(!esperadas.includes("empresa_id") && !esperadas.includes("disponibilidad"));
  // la consulta filtra por el chofer de la sesión (no solo el filtro posterior)
  const q = db.log.find((x) => x.tabla === "vehiculos");
  assert.deepEqual(q.filtros, [{ t: "eq", c: "chofer_id", v: U.choferA }]);
});

test("chofer: otras cuentas 403, eliminado o id inválido 401, error de base 500", async () => {
  assert.equal((await procesarMisVehiculos(escenario(), U.cliente)).status, 403);
  assert.equal((await procesarMisVehiculos(escenario(), U.admin)).status, 403);
  assert.equal((await procesarMisVehiculos(escenario(), U.titularEmpresa)).status, 403);
  assert.equal((await procesarMisVehiculos(escenario(), U.eliminado)).status, 401);
  assert.equal((await procesarMisVehiculos(escenario(), "no-es-uuid")).status, 401);
  assert.equal((await procesarMisVehiculos(escenario(), uid(999))).status, 401);
  assert.equal((await procesarMisVehiculos(escenario({ fallarEn: new Set(["vehiculos"]) }), U.choferA)).status, 500);
});

// ── Vehículos: cliente ────────────────────────────────────────────────────────────────────────────────────────────────

test("cliente: solo el vehículo ACTIVO de los choferes de SUS viajes visibles, con 6 columnas", async () => {
  const r = await procesarVehiculosDeMisViajes(escenario(), U.cliente);
  assert.equal(r.status, 200);
  assert.equal(r.body.usuario_id, U.cliente);
  // choferA (viajes 1 y 2) → 11. choferB solo en un viaje oculto, choferC es de otro cliente: fuera.
  assert.deepEqual(r.body.vehiculos.map((v) => v.id), [11]);
  assert.deepEqual(Object.keys(r.body.vehiculos[0]).sort(), COLUMNAS_VEHICULO_CLIENTE.split(",").map((c) => c.trim()).sort());
  assert.equal(r.body.vehiculos[0].cedula_verde_url, undefined, "sin URLs de documentos");
});

test("cliente: un vehiculo_activo_id que apunta a un vehículo AJENO no lo expone", async () => {
  const r = await procesarVehiculosDeMisViajes(escenario(), U.cliente);
  assert.ok(!r.body.vehiculos.some((v) => v.id === 31), "el 31 es de choferC, no del chofer inconsistente");
});

test("cliente: aislamiento entre clientes y vehículos de empresa", async () => {
  const otro = await procesarVehiculosDeMisViajes(escenario(), U.otroCliente);
  assert.deepEqual(otro.body.vehiculos.map((v) => v.id), [31]);
  // un chofer cuyo vehículo activo es de empresa (chofer_id NULL) no lo expone por esta ruta
  const db = escenario();
  db.T.usuarios.find((x) => x.id === U.choferA).vehiculo_activo_id = 91;
  const r = await procesarVehiculosDeMisViajes(db, U.cliente);
  assert.deepEqual(r.body.vehiculos, []);
});

test("cliente: sin viajes con chofer → lista vacía sin consultar vehículos; otras cuentas 403; errores 500", async () => {
  const db = escenario();
  db.T.cargas = db.T.cargas.filter((c) => c.cliente_id !== U.cliente);
  const r = await procesarVehiculosDeMisViajes(db, U.cliente);
  assert.deepEqual(r.body.vehiculos, []);
  assert.ok(!db.log.some((x) => x.tabla === "vehiculos"));
  assert.equal((await procesarVehiculosDeMisViajes(escenario(), U.choferA)).status, 403);
  assert.equal((await procesarVehiculosDeMisViajes(escenario(), U.titularEmpresa)).status, 403);
  assert.equal((await procesarVehiculosDeMisViajes(escenario(), "x")).status, 401);
  assert.equal((await procesarVehiculosDeMisViajes(escenario({ fallarEn: new Set(["cargas"]) }), U.cliente)).status, 500);
  assert.equal((await procesarVehiculosDeMisViajes(escenario({ fallarEn: new Set(["vehiculos"]) }), U.cliente)).status, 500);
});

// ── Estáticos: rutas y navegador ──────────────────────────────────────────────────────────────────────────────────────

function archivos(dir) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "node_modules" && n !== ".next") out.push(...archivos(p)); }
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}

test("rutas GET de vehículos: sesión firmada ESTRICTA (requerirSesion), nunca x-user-id", () => {
  const chofer = sinComentarios(leer("app/api/chofer/vehiculos/route.ts"));
  const get = chofer.slice(chofer.indexOf("export async function GET"), chofer.indexOf("export async function POST"));
  assert.ok(get.length > 0, "GET antes de POST");
  assert.match(get, /requerirSesion\(req\)/);
  assert.match(get, /procesarMisVehiculos\(supabaseAdmin, s\.userId, \{ almacen: almacenSupabase\(supabaseAdmin\), base: baseStorage\(\) \}\)/);
  assert.doesNotMatch(get, /x-user-id|resolverUsuario/);
  const cliente = sinComentarios(leer("app/api/cargas/vehiculos-cliente/route.ts"));
  assert.match(cliente, /requerirSesion\(req\)/);
  assert.match(cliente, /procesarVehiculosDeMisViajes\(supabaseAdmin, s\.userId\)/);
  assert.doesNotMatch(cliente, /x-user-id|resolverUsuario|export async function (POST|PUT|PATCH|DELETE)/);
});

test("navegador: NINGUNA lectura anon de vehiculos, documentacion_chofer ni viaje_evidencias; ninguna subida directa a esos buckets", () => {
  const servidor = /[\\/]app[\\/]api[\\/]|vehiculosServidor\.ts$|vueltaACasaServidor\.ts$|archivosPrivados\.ts$|adminArchivos\.ts$|almacenSupabase\.ts$|[\\/]lib[\\/]empresas[\\/]/;
  const prohibido = /from\(\s*["'](vehiculos|documentacion_chofer|viaje_evidencias)["']\s*\)|\.upload\(|getPublicUrl\(/;
  const conLectura = archivos(APP).filter((p) => !servidor.test(p) && !/\.test\.mjs$/.test(p) && prohibido.test(sinComentarios(readFileSync(p, "utf8"))));
  assert.deepEqual(conLectura.map((p) => relative(RAIZ, p).split(sep).join("/")), []);
  const src = leer("app/lib/vehiculosCliente.ts");
  assert.doesNotMatch(src, /lecturaAnonTransicion|from\s+["']\.\/supabase["']/, "sin alternativa anónima");
  // 401/403 o cookie de OTRA cuenta → aviso de sesión, sin datos
  const ses = leer("app/lib/sesionVencida.ts");
  assert.match(ses, /status === 401 \|\| status === 403 \|\| \(status === 200 && ajena\)/);
  assert.match(ses, /avisarSesionVencida\(\);\s*return \{ ok: false, motivo: "sesion" \}/);
});

test("navegador: los paneles usan las lecturas por servidor y muestran el aviso de sesión; el servidor no llega al navegador", () => {
  assert.match(leer("app/components/GestionVehiculosChofer.tsx"), /leerMisVehiculos\(choferId\)/);
  assert.match(leer("app/components/GestionVehiculosChofer.tsx"), /leerMiDocumentacion\(choferId\)/);
  const chofer = leer("app/panel-chofer/page.tsx");
  assert.match(chofer, /leerVehiculoActivo\(usuario\.id, activoId\)/);
  assert.equal((chofer.match(/leerMiDocumentacion\(usuario\.id\)/g) ?? []).length, 3);
  // una lectura fallida no saca al chofer de línea
  assert.match(chofer, /quiereOnline && !validacion\.puedeOnline && !lecturaPrivadaFallidaRef\.current/);
  const cliente = leer("app/panel-cliente/page.tsx");
  assert.match(cliente, /leerVehiculosDeMisViajes\(String\(usuario\.id\)\)/);
  assert.match(cliente, /vehiculosCacheRef\.current\?\.clave === clave/, "no pide al servidor en cada refresco de 5 s");
  const admin = leer("app/admin/page.tsx");
  assert.equal((admin.match(/leerEvidenciasAdmin\(/g) ?? []).length, 2);
  assert.equal((admin.match(/leerDocumentacionChoferAdmin\(/g) ?? []).length, 2);
  for (const p of ["app/panel-chofer/page.tsx", "app/panel-cliente/page.tsx", "app/admin/page.tsx", "app/viaje-activo/page.tsx"]) {
    assert.match(leer(p), /<AvisoSesionVencida \/>/, p);
  }
  for (const p of archivos(APP)) {
    const src = readFileSync(p, "utf8");
    if (/^\s*["']use client["']/.test(src) || /(vehiculosCliente|sesionVencida|vehiculos)\.ts$/.test(p)) {
      assert.doesNotMatch(src, /from\s+["'][^"']*(vehiculosServidor|archivosPrivados|adminArchivos|almacenSupabase)["']/, p);
    }
  }
  const srv = sinComentarios(readFileSync(join(AQUI, "vehiculosServidor.ts"), "utf8"));
  assert.doesNotMatch(srv, /from\("vehiculos"\)\.select\("\*"\)|select\(\s*["']\*["']/, "nunca select *");
});

// ── Cuentas suspendidas / rechazadas (cuenta `empresa` incluida) ─────────────────────────────────────────────────────

test("cuenta suspendida o rechazada: sin acceso al módulo de empresas aunque la cookie siga vigente; pendiente no bloquea", async () => {
  for (const estado of ["suspendido", "rechazado"]) {
    const db = escenario();
    db.T.usuarios.find((x) => x.id === U.titularEmpresa).estado_aprobacion = estado;
    assert.equal((await usuarioDeSesion(db, U.titularEmpresa)).status, 403, estado);
    assert.equal((await misEmpresas(db, U.titularEmpresa)).status, 403);
    assert.equal((await autorizarEmpresa(db, U.titularEmpresa, E.T, "gestionar_miembros")).status, 403);
    assert.equal((await procesarListarMiembros(db, U.titularEmpresa, E.T)).status, 403);
    assert.equal((await procesarEditarEmpresa(db, U.titularEmpresa, E.T, { nombre_fantasia: "X" })).status, 403);
  }
  // un chofer-titular suspendido por TILA tampoco gestiona
  const db = escenario();
  db.T.usuarios.find((x) => x.id === U.choferTitular).estado_aprobacion = "suspendido";
  assert.equal((await misEmpresas(db, U.choferTitular)).status, 403);
  // pendiente (valor por defecto de clientes y cuentas `empresa`) sigue funcionando
  const ok = await misEmpresas(escenario(), U.titularEmpresa);
  assert.equal(ok.ok, true);
  assert.equal(ok.empresas.length, 1);
});

test("login: la cuenta `empresa` suspendida o rechazada y el CLIENTE suspendido no inician sesión", () => {
  const src = leer("app/api/auth/login/route.ts");
  const bloque = src.match(/if \(usuario\.rol === "empresa"\) \{[\s\S]*?\n {4}\}/)?.[0] ?? "";
  assert.match(bloque, /aprobacion === "suspendido" \|\| aprobacion === "rechazado"/);
  assert.match(bloque, /status: 403/);
  assert.match(src, /usuario\.rol === "cliente" && usuario\.estado_aprobacion === "suspendido"\) \{\s*return NextResponse\.json\([\s\S]*?status: 403/);
  // los bloqueos van ANTES de emitir la sesión
  for (const marca of ['usuario.rol === "empresa"', 'usuario.rol === "cliente"']) {
    assert.ok(src.indexOf(marca) < src.indexOf("firmarSesion(String(usuario.id))"), marca);
  }
  // un cliente pendiente o rechazado entra como siempre (solo `suspendido` bloquea)
  assert.doesNotMatch(src, /rol === "cliente"[^\n]*rechazado/);
});

test("admin: la cuenta `empresa` se filtra, se distingue y se suspende/reactiva por la acción de estado de siempre", () => {
  const admin = leer("app/admin/page.tsx");
  assert.match(admin, /<option value="empresa">/);
  assert.match(admin, /usuario\.rol === "empresa" \? "bg-teal-600/);
  const bloque = admin.match(/\{usuario\.rol === "empresa" && \([\s\S]*?\)\)\}/)?.[0] ?? "";
  assert.match(bloque, /onActualizar\(usuario\.id, "estado_aprobacion", "suspendido"\)/);
  assert.match(bloque, /onActualizar\(usuario\.id, "estado_aprobacion", "aprobado"\)/);
  // la acción de estado no restringe por rol y suspende con estado_aprobacion
  const estado = leer("app/api/admin/usuarios/[id]/estado/route.ts");
  assert.match(estado, /suspender:\s+\{ estado_aprobacion: "suspendido", online: false \}/);
  assert.match(estado, /reactivar:\s+\{ estado_aprobacion: "aprobado" \}/);
  assert.match(estado, /resolverUsuario\(req, CRITICA\)\.userId/);
  assert.doesNotMatch(estado, /req\.headers\.get\("x-user-id"\)/);
  // la lista de admin trae todos los roles (no filtra cliente/chofer)
  assert.doesNotMatch(leer("app/api/admin/usuarios/route.ts"), /\.(eq|in)\(\s*"rol"/);
});

test("navegador: 403 de /api/empresas/mias → `cuenta_suspendida`; las tarjetas de los paneles no muestran nada", () => {
  assert.match(leer("app/hooks/useMisEmpresas.ts"), /r\.status === 403\) return \{ empresas: \[\], estado: "cuenta_suspendida" \}/);
  assert.match(leer("app/components/TarjetaEmpresaDadora.tsx"), /estado === "cuenta_suspendida"\) return null/);
  assert.match(leer("app/components/TarjetaEmpresasChofer.tsx"), /estado !== "ok"\) return null/);
  for (const p of ["app/empresa/page.tsx", "app/mi-empresa/page.tsx"]) assert.match(leer(p), /estado === "cuenta_suspendida"/, p);
});
