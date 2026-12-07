import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  ESTADOS_ACTIVOS_CLIENTE, ESTADOS_ACTIVOS_CHOFER, COLUMNAS_USUARIOS_CONSERVAR, COLUMNAS_USUARIOS_ANONIMIZAR, ESTADOS_SOLICITUD,
  TEXTO_BLOQUEO,
} from "../../app/lib/eliminacion/reglas.ts";

// Tests ESTÁTICOS de E1/E2 (eliminación de cuentas). No se ejecuta SQL ni se conecta a ninguna base: se verifica el
// TEXTO de las migraciones y rollbacks. La validación real (ejecución) se hace en staging (docs/seguridad/09-…).
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const leer = (rel) => readFileSync(join(RAIZ, rel), "utf8");
const sinComentarios = (s) => s.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");

const E1 = sinComentarios(leer("supabase/migrations/20261203_eliminacion_cuentas_modelo.sql"));
const E2 = sinComentarios(leer("supabase/migrations/20261203_eliminacion_cuentas_funciones.sql"));
const R1 = sinComentarios(leer("supabase/rollbacks/20261203_eliminacion_cuentas_modelo.rollback.sql"));
const R2 = sinComentarios(leer("supabase/rollbacks/20261203_eliminacion_cuentas_funciones.rollback.sql"));

/** Contenido de `nombre text[] := ARRAY[...]` en el SQL. */
function arraySql(sql, variable) {
  const m = new RegExp(`${variable}\\s+text\\[\\]\\s*:=\\s*ARRAY\\[([^\\]]*)\\]`, "i").exec(sql);
  assert.ok(m, `no se encontró ${variable}`);
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}
/** Cuerpo de una función ($fn$ … $fn$). */
function cuerpo(sql, nombre) {
  const i = sql.indexOf(`FUNCTION public.${nombre}(`);
  assert.ok(i >= 0, `no existe ${nombre}`);
  const a = sql.indexOf("$fn$", i);
  const b = sql.indexOf("$fn$", a + 4);
  return sql.slice(i, b + 4);
}

const TABLAS_NUEVAS = ["configuracion_eliminacion", "politica_retencion_datos", "solicitudes_eliminacion_cuenta",
  "retenciones_baja", "intentos_eliminacion_web"];

test("E1/E2 y sus rollbacks son transaccionales (BEGIN … COMMIT) y verifican su resultado", () => {
  for (const [n, sql] of Object.entries({ E1, E2, R1, R2 })) {
    assert.match(sql, /^\s*BEGIN;/m, n);
    assert.match(sql, /COMMIT;\s*$/, n);
  }
  assert.match(E1, /E1 OK/);
  assert.match(E2, /E2 OK/);
});

test("E1: cada tabla nueva tiene RLS, sin acceso para anon/authenticated, y la verificación lo comprueba", () => {
  for (const t of TABLAS_NUEVAS) {
    assert.match(E1, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t} \\(`), t);
    assert.match(E1, new RegExp(`ALTER TABLE public\\.${t}\\s+ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(E1.includes(`'${t}'`), `${t} en la verificación`);
  }
  assert.match(E1, /REVOKE ALL ON TABLE[\s\S]*FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(E1, /GRANT[^;]*TO (anon|authenticated)/);
  assert.doesNotMatch(E1, /CREATE POLICY/i);
});

test("E1: el único cambio sobre tablas existentes es una columna NULLABLE en usuarios (aditivo)", () => {
  const alters = [...E1.matchAll(/ALTER TABLE public\.(\w+)\s+([^;]+);/g)].filter((m) => !TABLAS_NUEVAS.includes(m[1]));
  assert.deepEqual(alters.map((m) => `${m[1]}: ${m[2].replace(/\s+/g, " ").trim()}`),
    ["usuarios: ADD COLUMN IF NOT EXISTS anonimizado_at timestamptz NULL"]);
  // Ninguna SENTENCIA de escritura destructiva (los GRANT mencionan UPDATE como privilegio, no lo ejecutan).
  assert.doesNotMatch(E1, /^\s*(UPDATE|DELETE FROM|TRUNCATE|DROP)\b/im);
  assert.doesNotMatch(E1, /;\s*(UPDATE|DELETE FROM|TRUNCATE|DROP)\b/i);
});

test("E1: estados de solicitud = reglas.ts; una sola solicitud abierta por usuario (índice único parcial)", () => {
  const m = /estado\s+text\s+NOT NULL DEFAULT 'confirmada'\s+CHECK \(estado IN \(([^)]*)\)\)/.exec(E1);
  assert.ok(m);
  assert.deepEqual([...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]), [...ESTADOS_SOLICITUD]);
  assert.match(E1, /CREATE UNIQUE INDEX IF NOT EXISTS ux_eliminacion_abierta_por_usuario[\s\S]*WHERE estado IN \('pendiente_verificacion', 'confirmada'\)/);
});

test("E1: política — 10 años (120 meses) para lo contable 'definido'; chats, evidencias y consentimientos PENDIENTES de validación jurídica", () => {
  const fila = (cat) => new RegExp(`\\('${cat}',[^\\n]*`).exec(E1)?.[0] ?? "";
  for (const c of ["identidad_fiscal", "cobro_transportista", "registros_operaciones"]) {
    assert.match(fila(c), /, 120, /, c);
    assert.match(fila(c), /'definido'\)/, c);
  }
  for (const c of ["chat_mensajes", "evidencias_viaje", "consentimientos_legales", "solicitud_eliminacion"]) {
    assert.match(fila(c), /'pendiente_validacion_juridica'\)/, c);
  }
  for (const c of ["datos_cuenta", "documentacion_transportista", "vehiculos", "gps_viaje"]) {
    assert.match(fila(c), /'eliminar_inmediato', NULL,/, c);
  }
  assert.match(E1, /plazo_dias_habiles\s+integer\s+NOT NULL DEFAULT 5/);
  // Los datos retenidos solo pueden ser los mínimos fiscales/de cobro.
  assert.match(E1, /CHECK \(datos IS NULL OR categoria IN \('identidad_fiscal', 'cobro_transportista'\)\)/);
});

test("E1: los intentos del formulario web solo admiten claves HMAC (64 hex), nunca email ni IP", () => {
  const t = /CREATE TABLE IF NOT EXISTS public\.intentos_eliminacion_web \(([\s\S]*?)\n\);/.exec(E1)[1];
  assert.doesNotMatch(t, /\b(email|ip)\b/i);
  assert.match(t, /clave_cuenta text\s+NOT NULL CHECK \(clave_cuenta ~ '\^\[0-9a-f\]\{64\}\$'\)/);
});

test("E2: listas de estados activos y clasificación de columnas IDÉNTICAS a reglas.ts", () => {
  assert.deepEqual(arraySql(E2, "v_activos_cliente"), [...ESTADOS_ACTIVOS_CLIENTE]);
  assert.deepEqual(arraySql(E2, "v_activos_chofer"), [...ESTADOS_ACTIVOS_CHOFER]);
  assert.deepEqual(arraySql(E2, "v_cols_conservar"), [...COLUMNAS_USUARIOS_CONSERVAR]);
  assert.deepEqual(arraySql(E2, "v_cols_anonimizar"), [...COLUMNAS_USUARIOS_ANONIMIZAR]);
});

test("E2: todo código de bloqueo que emite el SQL tiene texto para el usuario", () => {
  const codigos = [...cuerpo(E2, "eliminacion_evaluar_bloqueos").matchAll(/'codigo', '([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(codigos.length >= 7);
  for (const c of codigos) assert.ok(TEXTO_BLOQUEO[c], c);
});

test("E2: la ejecución anonimiza EXACTAMENTE las columnas clasificadas y aborta ante columnas sin clasificar", () => {
  const f = cuerpo(E2, "ejecutar_eliminacion_cuenta");
  const upd = /UPDATE public\.usuarios SET\s+nombre = 'Usuario eliminado'([\s\S]*?)WHERE id = u\.id;/.exec(f);
  assert.ok(upd, "falta el UPDATE de anonimización");
  const asignadas = [...("nombre = x," + upd[1]).matchAll(/(\w+)\s*=/g)].map((m) => m[1]);
  const anonimizadas = asignadas.filter((c) => !["online", "eliminado", "anonimizado_at"].includes(c));
  assert.deepEqual([...anonimizadas].sort(), [...COLUMNAS_USUARIOS_ANONIMIZAR].sort());
  assert.match(f, /RAISE EXCEPTION 'ELIMINACION_ABORTADA: columnas de usuarios sin clasificar/);
  assert.match(f, /eliminado = true, anonimizado_at = now\(\)/);
  assert.match(f, /email = v_email_anon/);
  assert.match(f, /password = NULL/);
});

test("E2: ejecución — bloquea usuario y solicitud (FOR UPDATE), re-evalúa bloqueos, exige admin distinto del titular, idempotente", () => {
  const f = cuerpo(E2, "ejecutar_eliminacion_cuenta");
  assert.match(f, /FROM public\.solicitudes_eliminacion_cuenta WHERE id = p_solicitud FOR UPDATE/);
  assert.match(f, /FROM public\.usuarios WHERE id = s\.usuario_id FOR UPDATE/);
  assert.ok(f.indexOf("FOR UPDATE") < f.indexOf("eliminacion_evaluar_bloqueos(s.usuario_id, s.id)"));
  assert.ok(f.indexOf("eliminacion_evaluar_bloqueos(s.usuario_id, s.id)") < f.indexOf("UPDATE public.usuarios SET\n    nombre"));
  assert.match(f, /IF s\.estado = 'ejecutada' THEN[\s\S]*'ya_ejecutada', true/);
  assert.match(f, /p_actor = s\.usuario_id/);
  assert.match(f, /rol = 'admin'/);
});

test("E2: la ejecución NUNCA borra la fila de usuarios, ni consentimientos, viajes, pagos o billetera, ni toca backups", () => {
  const f = cuerpo(E2, "ejecutar_eliminacion_cuenta");
  for (const t of ["usuarios", "consentimientos_legales", "cargas", "billetera_chofer", "paradas_viaje", "documentos_legales"]) {
    assert.doesNotMatch(f, new RegExp(`DELETE FROM public\\.${t}\\b`), t);
  }
  assert.doesNotMatch(f, /UPDATE public\.consentimientos_legales/);
  assert.doesNotMatch(E1 + E2 + R1 + R2, /backup_/i);
  assert.doesNotMatch(f, /storage\.objects/);
  // En cargas solo borra la posición GPS.
  const updCargas = /UPDATE public\.cargas\s+SET ([^\n]*)/.exec(f)[1];
  assert.equal(updCargas.trim(), "lat = NULL, lng = NULL, velocidad = NULL, velocidad_kmh = NULL, gps_actualizado = NULL, ultima_senal_at = NULL");
});

test("E2: trigger — SECURITY DEFINER con search_path fijo, solo INSERT y UPDATE OF chofer_id, serializa con FOR KEY SHARE", () => {
  const f = cuerpo(E2, "impedir_operacion_nueva_con_baja");
  assert.match(f, /SECURITY DEFINER\s+SET search_path = public, pg_temp/);
  assert.match(f, /FOR KEY SHARE/);
  assert.match(f, /NEW\.chofer_id IS NOT DISTINCT FROM OLD\.chofer_id THEN\s+RETURN NEW;/);
  assert.match(f, /estado = 'confirmada'/);
  assert.match(E2, /CREATE TRIGGER trg_baja_impide_publicar\s+BEFORE INSERT ON public\.cargas/);
  assert.match(E2, /CREATE TRIGGER trg_baja_impide_asignar\s+BEFORE UPDATE OF chofer_id ON public\.cargas/);
  // Ningún otro trigger nuevo (GPS, estado, pagos y evidencias no lo disparan).
  assert.equal([...E2.matchAll(/CREATE TRIGGER/g)].length, 2);
});

test("E2: ninguna función queda ejecutable por anon/authenticated", () => {
  for (const fn of ["eliminacion_evaluar_bloqueos(uuid, bigint)", "ejecutar_eliminacion_cuenta(bigint, uuid)",
                    "purgar_retenciones_vencidas(date)", "impedir_operacion_nueva_con_baja()"]) {
    assert.ok(E2.includes(`REVOKE ALL ON FUNCTION public.${fn}`), fn);
  }
  assert.doesNotMatch(E2, /GRANT EXECUTE[^;]*TO (anon|authenticated|PUBLIC)/);
});

test("E2: purga — respeta reclamos abiertos y deja lo contable/consentimientos a revisión manual", () => {
  const f = cuerpo(E2, "purgar_retenciones_vencidas");
  assert.match(f, /IF r\.reclamo_abierto THEN[\s\S]*CONTINUE;/);
  assert.match(f, /v_accion = 'conservar_revision'[\s\S]*'requiere_revision_manual'/);
  assert.doesNotMatch(f, /DELETE FROM public\.(cargas|billetera_chofer|consentimientos_legales|usuarios)\b/);
});

test("rollbacks: E1 se niega con solicitudes, retenciones o cuentas anonimizadas; exige E2 revertida antes", () => {
  assert.match(R1, /solicitud\(es\) de eliminación registradas/);
  assert.match(R1, /retención\(es\) registradas/);
  assert.match(R1, /cuenta\(s\) anonimizadas/);
  assert.match(R1, /primero aplicar el rollback de E2/);
  assert.match(R2, /DROP TRIGGER IF EXISTS trg_baja_impide_publicar ON public\.cargas/);
  assert.match(R2, /DROP TRIGGER IF EXISTS trg_baja_impide_asignar\s+ON public\.cargas/);
  assert.doesNotMatch(R2, /DROP TABLE|DELETE|UPDATE/);
});
