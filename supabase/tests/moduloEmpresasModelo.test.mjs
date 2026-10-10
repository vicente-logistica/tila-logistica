import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import * as D from "../../scripts/staging/seed/datos.mjs";

// Tests estáticos de la FASE 1 del módulo de empresas (supabase/migrations/20261009_modulo_empresas_modelo.sql).
// No se ejecuta SQL: se verifica el texto de la migración y del rollback contra el esquema real de producción
// (docs/staging/sql, foto del 2026-09-19) y contra la máquina de estados real de la app.
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const leer = (rel) => readFileSync(join(RAIZ, rel), "utf8");
// /\r?\n/: checkout de Windows con CRLF (ver programarPurgaCoordenadas.test.mjs).
const sinComentarios = (s) => s.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
const MIG = sinComentarios(leer("supabase/migrations/20261009_modulo_empresas_modelo.sql"));
const RB = sinComentarios(leer("supabase/rollbacks/20261009_modulo_empresas_modelo.rollback.sql"));
const ESQUEMA = leer("docs/staging/sql/01-schema.sql");
const RESTRICCIONES = leer("docs/staging/sql/02-constraints.sql");

const TABLAS_NUEVAS = ["empresas", "empresa_miembros", "empresa_invitaciones", "empresa_depositos", "documentacion_empresa",
  "flota_habilitaciones", "chofer_contexto", "viaje_asignaciones", "billetera_empresa"];
const COLUMNAS_CARGAS = ["empresa_cliente_id", "empresa_transportista_id", "vehiculo_id", "aceptada_por", "modo_asignacion"];
const COLUMNAS_VEHICULOS = ["empresa_id", "disponibilidad"];

/** Sentencias fuera de los bloques DO $x$ … $x$ y de los cuerpos de función $fn$ … $fn$. */
function sentenciasFueraDeBloques(sql) {
  return sql.replace(/\$(\w+)\$[\s\S]*?\$\1\$/g, "$$BLOQUE$$").split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}
const SENTENCIAS = sentenciasFueraDeBloques(MIG);
const columnasDe = (tabla) => {
  const m = new RegExp(`create table public\\.${tabla} \\(([\\s\\S]*?)\\n\\);`).exec(ESQUEMA);
  assert.ok(m, `existe ${tabla} en 01-schema.sql`);
  return Object.fromEntries(m[1].split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((p) => p[0]).map((p) => [p[0], p.slice(1).join(" ")]));
};

// ═══════════════ Estructura y transacción ═══════════════
test("una sola transacción, con guarda previa y verificación final", () => {
  assert.match(MIG, /^\s*BEGIN;/m); assert.match(MIG, /^COMMIT;\s*$/m);
  const g = MIG.indexOf("DO $guarda$"), v = MIG.indexOf("DO $verificacion$");
  assert.ok(g > 0 && v > g);
  assert.match(MIG, /CREATE TEMP TABLE fase1_conteos ON COMMIT DROP/, "guarda los conteos para verificar que no se pierde nada");
  assert.match(MIG, /cambió la cantidad de usuarios\/vehiculos\/cargas/);
});
test("no modifica datos: sin INSERT/UPDATE/DELETE sobre tablas existentes (solo el bucket nuevo)", () => {
  for (const s of SENTENCIAS) {
    assert.doesNotMatch(s, /^(UPDATE|DELETE|TRUNCATE)\b/i, s.slice(0, 80));
    if (/^INSERT\b/i.test(s)) assert.match(s, /^INSERT INTO storage\.buckets .* ON CONFLICT \(id\) DO NOTHING$/, s.slice(0, 80));
  }
});
test("usuarios NO se toca (ni columnas ni restricciones); solo se la referencia en FKs", () => {
  assert.doesNotMatch(MIG, /ALTER TABLE public\.usuarios/i);
  assert.doesNotMatch(MIG, /usuarios_vehiculo_activo_id_fkey|ON public\.usuarios/i);
});
test("en tablas EXISTENTES solo se agregan columnas, índices y restricciones nuevas; el único cambio es chofer_id DROP NOT NULL (justificado)", () => {
  const alter = SENTENCIAS.filter((s) => /^ALTER TABLE public\.(cargas|vehiculos)/.test(s));
  const permitidas = [
    /^ALTER TABLE public\.(cargas|vehiculos) ADD COLUMN IF NOT EXISTS /,
    /^ALTER TABLE public\.vehiculos ALTER COLUMN chofer_id DROP NOT NULL$/,
    /^ALTER TABLE public\.vehiculos VALIDATE CONSTRAINT vehiculos_un_solo_dueno$/,
  ];
  for (const s of alter) assert.ok(permitidas.some((re) => re.test(s)), `ALTER no permitido: ${s.slice(0, 100)}`);
  assert.doesNotMatch(MIG, /DROP CONSTRAINT|DROP COLUMN|DROP TABLE|DROP INDEX/i);
  assert.doesNotMatch(MIG, /vehiculos_chofer_id_fkey[^']*DROP|ALTER CONSTRAINT/i, "la FK con borrado en cascada no se toca");
  assert.match(RESTRICCIONES, /vehiculos_chofer_id_fkey FOREIGN KEY \(chofer_id\) REFERENCES usuarios\(id\) ON DELETE CASCADE/, "foto de producción");
});
test("las columnas nuevas en cargas/vehiculos son opcionales o tienen DEFAULT (las filas actuales no cambian de significado)", () => {
  for (const [tabla, cols] of [["cargas", COLUMNAS_CARGAS], ["vehiculos", COLUMNAS_VEHICULOS]]) {
    const bloque = SENTENCIAS.find((s) => s.startsWith(`ALTER TABLE public.${tabla} ADD COLUMN`));
    assert.ok(bloque, tabla);
    for (const c of cols) {
      const def = new RegExp(`ADD COLUMN IF NOT EXISTS ${c} ([^,]*)`).exec(bloque);
      assert.ok(def, `${tabla}.${c}`);
      assert.ok(/\bNULL\b/.test(def[1]) && !/NOT NULL/.test(def[1]) || /NOT NULL DEFAULT '/.test(def[1]), `${tabla}.${c}: ${def[1]}`);
    }
  }
});
test("tipos coherentes con el esquema real: ids de cargas/vehiculos bigint y de usuarios uuid", () => {
  assert.match(columnasDe("cargas").id, /^bigint/);
  assert.match(columnasDe("vehiculos").id, /^bigint/);
  assert.match(columnasDe("usuarios").id, /^uuid/);
  assert.match(MIG, /vehiculo_id\s+bigint NULL REFERENCES public\.vehiculos\(id\)/);
  assert.match(MIG, /viaje_id\s+bigint\s+NOT NULL UNIQUE/);
  for (const c of COLUMNAS_CARGAS.concat(COLUMNAS_VEHICULOS)) assert.ok(!(c in columnasDe("cargas")) && !(c in columnasDe("vehiculos")), `${c} no existía`);
});
test("vehiculos: el CHECK de dueño único lo cumplen TODAS las filas posibles de hoy (chofer_id siempre presente) y el seed de staging", () => {
  assert.match(columnasDe("vehiculos").chofer_id, /not null/, "hoy chofer_id es NOT NULL → toda fila actual tiene chofer y no tiene empresa");
  assert.match(MIG, /CHECK \(\(chofer_id IS NOT NULL\) <> \(empresa_id IS NOT NULL\)\) NOT VALID/);
  for (const v of D.vehiculos("x")) assert.ok(v.chofer_id && !("empresa_id" in v), `seed vehiculo ${v.id}`);
});

// ═══════════════ Viajes simultáneos ═══════════════
function estadosActivosDeLaApp() {
  const transiciones = leer("app/api/cargas/estado/route.ts");
  const pares = [...transiciones.matchAll(/^\s*"([^"]+)":\s*"([^"]+)",/gm)].map((m) => [m[1], m[2]]);
  const todos = new Set(pares.flat());
  todos.delete("pendiente"); todos.delete("Viaje finalizado"); // antes de aceptar y después de terminar
  const activa = /const ESTADOS_ACTIVOS = \[([\s\S]*?)\]/.exec(leer("app/api/cargas/activa/route.ts"))[1];
  const panel = /const ESTADOS_ACTIVOS = \[([\s\S]*?)\]/.exec(leer("app/panel-chofer/page.tsx"))[1];
  const lista = (s) => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  return { maquina: [...todos].sort(), activa: lista(activa), panel: lista(panel) };
}
test("los estados ACTIVOS de los índices son exactamente los de la máquina de estados real de la app", () => {
  const app = estadosActivosDeLaApp();
  assert.deepEqual(app.maquina, ["Carga retirada", "Chofer asignado", "Descarga completada", "En camino", "En ruta"]);
  assert.deepEqual(app.activa, app.maquina, "app/api/cargas/activa/route.ts");
  assert.deepEqual(app.panel, app.maquina, "app/panel-chofer/page.tsx");
  const indices = [...MIG.matchAll(/CREATE UNIQUE INDEX IF NOT EXISTS (cargas_\w+)[\s\S]*?estado IN \(([^)]*)\)/g)];
  assert.equal(indices.length, 2);
  for (const [, nombre, lista] of indices) assert.deepEqual([...lista.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), app.maquina, nombre);
});
test("los índices de viajes simultáneos solo cubren columnas NUEVAS (hoy todas NULL): ningún viaje ni flujo actual queda afectado", () => {
  const veh = /CREATE UNIQUE INDEX IF NOT EXISTS cargas_un_viaje_activo_por_vehiculo\s+ON public\.cargas \(vehiculo_id\)\s+WHERE vehiculo_id IS NOT NULL/.test(MIG);
  const cho = /CREATE UNIQUE INDEX IF NOT EXISTS cargas_un_viaje_empresa_activo_por_chofer\s+ON public\.cargas \(chofer_id\)\s+WHERE empresa_transportista_id IS NOT NULL/.test(MIG);
  assert.ok(veh && cho);
  // No hay un índice único general por chofer (hoy un chofer independiente PUEDE tener más de un viaje activo).
  for (const m of MIG.matchAll(/CREATE UNIQUE INDEX[^;]*ON public\.cargas \(chofer_id\)[^;]*;/g)) assert.match(m[0], /empresa_transportista_id IS NOT NULL/);
});

// ═══════════════ Seguridad de lo nuevo ═══════════════
test("cada tabla nueva: RLS activo, incluida en el REVOKE de anon/authenticated/PUBLIC, y ninguna policy ni GRANT", () => {
  const revoke = SENTENCIAS.find((s) => s.startsWith("REVOKE ALL ON TABLE"));
  assert.ok(revoke && /FROM PUBLIC, anon, authenticated$/.test(revoke));
  for (const t of TABLAS_NUEVAS) {
    assert.match(MIG, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t} \\(`), t);
    assert.match(MIG, new RegExp(`ALTER TABLE public\\.${t}\\s+ENABLE ROW LEVEL SECURITY`), `${t}: RLS`);
    assert.ok(revoke.includes(`public.${t}`), `${t}: REVOKE`);
  }
  assert.doesNotMatch(MIG, /CREATE POLICY|^\s*GRANT /im);
  assert.match(MIG, /REVOKE ALL ON SEQUENCE public\.viaje_asignaciones_id_seq FROM PUBLIC, anon, authenticated/);
  assert.match(MIG, /REVOKE ALL ON FUNCTION public\.prevenir_cambio_viaje_asignacion\(\) FROM PUBLIC, anon, authenticated/);
});
test("documentos de empresa: bucket PRIVADO, con límite de tamaño y tipos, sin policies; la tabla guarda rutas, nunca URLs", () => {
  assert.match(MIG, /VALUES \('documentacion-empresas', 'documentacion-empresas', false, 10485760,/);
  assert.match(MIG, /ruta_archivo\s+text\s+NOT NULL CHECK \(ruta_archivo !~\* '\^https\?:\/\/'/);
  assert.match(MIG, /ya existe un bucket documentacion-empresas PÚBLICO/, "aborta si el bucket existiera público");
});
test("funciones nuevas con search_path fijo y sin SECURITY DEFINER", () => {
  assert.match(MIG, /CREATE OR REPLACE FUNCTION public\.prevenir_cambio_viaje_asignacion\(\)[\s\S]*?SET search_path = public, pg_temp/);
  assert.doesNotMatch(MIG, /SECURITY DEFINER/i);
});
test("viaje_asignaciones es append-only y sin FK a cargas (no bloquea el borrado de cargas del admin)", () => {
  assert.match(MIG, /BEFORE UPDATE OR DELETE ON public\.viaje_asignaciones/);
  const tabla = /CREATE TABLE IF NOT EXISTS public\.viaje_asignaciones \(([\s\S]*?)\n\);/.exec(MIG)[1];
  assert.doesNotMatch(tabla, /REFERENCES public\.(cargas|usuarios|vehiculos)/);
});

// ═══════════════ Reglas de negocio del diseño ═══════════════
test("pertenencias: varios roles por usuario, varias empresas por chofer y un único titular activo por empresa", () => {
  const m = /CREATE TABLE IF NOT EXISTS public\.empresa_miembros \(([\s\S]*?)\n\);/.exec(MIG)[1];
  assert.match(m, /roles\s+text\[\]\s+NOT NULL CHECK \(cardinality\(roles\) >= 1\s+AND roles <@ ARRAY\['titular', 'administrador', 'despachante', 'chofer'\]::text\[\]\)/);
  assert.match(m, /UNIQUE \(empresa_id, usuario_id\)/);
  assert.match(MIG, /empresa_miembros_un_titular_activo\s+ON public\.empresa_miembros \(empresa_id\) WHERE estado = 'activo' AND 'titular' = ANY \(roles\)/);
  // Incompatibilidad del plan anterior: NO debe existir un único por usuario (una sola empresa por chofer).
  assert.doesNotMatch(MIG, /UNIQUE INDEX[^;]*ON public\.empresa_miembros \(usuario_id\)/);
  assert.doesNotMatch(MIG, /usuarios[^;]*\brol\b/i, "el rol de usuarios no se usa para permisos de empresa");
});
test("empresas: dos tipos, CUIT de 11 dígitos único por tipo, verificación y política de aceptación configurable", () => {
  assert.match(MIG, /tipo\s+text\s+NOT NULL CHECK \(tipo IN \('dadora', 'transportista'\)\)/);
  assert.match(MIG, /cuit\s+text\s+NOT NULL CHECK \(cuit ~ '\^\[0-9\]\{11\}\$'\)/);
  assert.match(MIG, /UNIQUE \(cuit, tipo\)/);
  assert.match(MIG, /politica_aceptacion\s+text\s+NOT NULL DEFAULT 'ambos' CHECK \(politica_aceptacion IN \('chofer', 'despachante', 'ambos'\)\)/);
  assert.match(MIG, /estado_verificacion\s+text\s+NOT NULL DEFAULT 'pendiente'/);
});
test("contexto del chofer: sin fila = independiente como hoy; el vehículo del contexto solo existe para una empresa", () => {
  assert.match(MIG, /CHECK \(empresa_id IS NOT NULL OR vehiculo_id IS NULL\)/);
});
test("invitaciones con token solo hasheado; depósitos sin coordenadas de Google", () => {
  assert.match(MIG, /token_hash\s+text\s+NOT NULL UNIQUE CHECK \(token_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  const dep = /CREATE TABLE IF NOT EXISTS public\.empresa_depositos \(([\s\S]*?)\n\);/.exec(MIG)[1];
  assert.doesNotMatch(dep, /\b(lat|lng|place_id)\b/);
});

// ═══════════════ Rollback ═══════════════
test("rollback: guarda que aborta si el módulo ya tiene datos (nunca pierde datos)", () => {
  assert.match(RB, /^\s*BEGIN;/m); assert.match(RB, /^COMMIT;\s*$/m);
  assert.match(RB, /tiene datos\. Apagar el módulo/);
  assert.match(RB, /hay cargas con datos de empresa o vehículo/);
  assert.match(RB, /hay vehículos de empresa/);
  assert.ok(RB.indexOf("DO $guarda$") < RB.indexOf("DROP "), "la guarda va antes de cualquier DROP");
});
test("rollback: deshace TODO lo que crea la migración y restaura vehiculos.chofer_id NOT NULL", () => {
  for (const t of TABLAS_NUEVAS) assert.match(RB, new RegExp(`DROP TABLE IF EXISTS public\\.${t};`), t);
  for (const c of COLUMNAS_CARGAS) assert.match(RB, new RegExp(`DROP COLUMN IF EXISTS ${c}\\b`), `cargas.${c}`);
  for (const c of COLUMNAS_VEHICULOS) assert.match(RB, new RegExp(`DROP COLUMN IF EXISTS ${c}\\b`), `vehiculos.${c}`);
  for (const m of MIG.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)\s+ON public\.(cargas|vehiculos)\b/g)) assert.match(RB, new RegExp(`DROP INDEX IF EXISTS public\\.${m[1]};`), m[1]);
  for (const c of ["cargas_modo_asignacion_check", "vehiculos_un_solo_dueno", "vehiculos_disponibilidad_check"]) assert.match(RB, new RegExp(`DROP CONSTRAINT IF EXISTS ${c};`), c);
  assert.match(RB, /DROP FUNCTION IF EXISTS public\.prevenir_cambio_viaje_asignacion\(\);/);
  assert.match(RB, /ALTER TABLE public\.vehiculos ALTER COLUMN chofer_id SET NOT NULL;/);
  assert.ok(RB.indexOf("DROP TABLE IF EXISTS public.empresas;") > RB.indexOf("DROP COLUMN IF EXISTS empresa_id"), "empresas se borra después de quitar las FK que la referencian");
});
test("rollback: no toca filas existentes ni borra directo en storage", () => {
  for (const s of sentenciasFueraDeBloques(RB)) assert.doesNotMatch(s, /^(UPDATE|DELETE|INSERT|TRUNCATE)\b/i, s.slice(0, 80));
  assert.doesNotMatch(RB, /storage\.(buckets|objects)/);
  assert.ok(existsSync(join(RAIZ, "supabase/rollbacks/20261009_modulo_empresas_modelo.rollback.sql")));
});
