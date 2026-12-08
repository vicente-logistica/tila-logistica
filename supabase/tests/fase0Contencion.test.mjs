import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";
import {
  CONSULTAS_VIGENTES, COLUMNAS_USUARIOS_ANON, COLUMNAS_USUARIOS_ANON_VIGENTES, COLUMNAS_USUARIOS_TODAS, ARCHIVOS_CLIENTE_ANON,
} from "../../scripts/staging/smoke/consultas-anon-frontend.mjs";
import { auditar } from "../../scripts/staging/auditar-sql-solo-lectura.mjs";

// Tests estáticos de la Fase 0 · contención C2–C5 (docs/seguridad/03-FASE0-CONTENCION.md).
// No se ejecuta SQL ni se conecta a nada: se verifica el TEXTO de migraciones, rollbacks y verificaciones, y se recorre
// el código del navegador para que el inventario de consultas anon (y la lista de columnas de C4) no quede desactualizado.
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const leer = (rel) => readFileSync(join(RAIZ, rel), "utf8");
// /\r?\n/: checkout de Windows con CRLF (ver programarPurgaCoordenadas.test.mjs).
const sinComentarios = (s) => s.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
const norm = (s) => s.toLowerCase().replace(/\s+/g, " ").replace(/\s*;\s*$/, "").trim();

const MIG = {
  C2: "20260929_restringir_update_anon_usuarios",
  C3: "20261009_ocultar_admins_lectura_anon",
  C4: "20261009_usuarios_columnas_lectura_anon",
  C5A: "20261009_quitar_insert_anon_usuarios",
  C5B: "20261009_quitar_insert_anon_evidencias_paradas",
};
const migracion = (k) => sinComentarios(leer(`supabase/migrations/${MIG[k]}.sql`));
const rollback = (k) => sinComentarios(leer(`supabase/rollbacks/${MIG[k]}.rollback.sql`));

/** Definición de una policy tal como está en la foto de producción (docs/staging/sql/05-rls-policies.sql). */
const FOTO_PROD = sinComentarios(leer("docs/staging/sql/05-rls-policies.sql"));
function policyEn(texto, nombre) {
  const m = new RegExp(`create policy "${nombre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[\\s\\S]*?;`, "i").exec(texto);
  assert.ok(m, `existe CREATE POLICY "${nombre}"`);
  return norm(m[0]);
}
/** Sentencias fuera de los bloques DO $...$ (lo que realmente cambia la base). */
function sentenciasFueraDeDo(sql) {
  const sinDo = sql.replace(/DO \$(\w+)\$[\s\S]*?\$\1\$;/g, "");
  return sinDo.split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}
const listaColumnas = (s) => s.split(",").map((c) => c.replace(/['\s]/g, "")).filter(Boolean);

// ═══════════════ Estructura común de las migraciones y rollbacks nuevos ═══════════════
for (const k of ["C3", "C4", "C5A", "C5B"]) {
  test(`${k}: transacción + guarda previa + verificación posterior, y sin DML ni DDL de tablas`, () => {
    const sql = migracion(k);
    assert.match(sql, /^\s*BEGIN;/m); assert.match(sql, /^COMMIT;\s*$/m);
    const iGuarda = sql.indexOf("DO $guarda$"), iVerif = sql.indexOf("DO $verificacion$");
    assert.ok(iGuarda > 0 && iVerif > iGuarda, "guarda antes del cambio y verificación después");
    for (const s of sentenciasFueraDeDo(sql)) {
      assert.match(s, /^(BEGIN|COMMIT|ALTER POLICY|DROP POLICY IF EXISTS|REVOKE SELECT ON TABLE public\.usuarios|GRANT SELECT \()/, `sentencia no esperada: ${s.slice(0, 80)}`);
    }
    assert.doesNotMatch(sql, /\b(DROP TABLE|TRUNCATE|DELETE FROM|INSERT INTO|UPDATE public\.|ALTER TABLE|CREATE TABLE)\b/i);
  });
  test(`${k}: tiene su rollback en supabase/rollbacks/ (nunca en migrations/)`, () => {
    assert.ok(existsSync(join(RAIZ, `supabase/rollbacks/${MIG[k]}.rollback.sql`)));
    const r = rollback(k);
    assert.match(r, /^\s*BEGIN;/m); assert.match(r, /^COMMIT;\s*$/m); assert.match(r, /DO \$verificacion\$/);
  });
}
test("ningún rollback quedó dentro de supabase/migrations/ y la migración C2 existente sigue igual de corta", () => {
  assert.deepEqual(readdirSync(join(RAIZ, "supabase/migrations")).filter((f) => /rollback/i.test(f)), []);
  const c2 = sentenciasFueraDeDo(migracion("C2"));
  assert.deepEqual(c2, [
    'DROP POLICY IF EXISTS "anon_update_usuarios_permisivo" ON public.usuarios',
    "REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.usuarios FROM anon, authenticated",
  ]);
});

// ═══════════════ C2: rollback ═══════════════
test("rollback C2: recrea la policy de UPDATE con el texto EXACTO de producción y devuelve solo UPDATE", () => {
  const r = rollback("C2");
  assert.equal(policyEn(r, "anon_update_usuarios_permisivo"), policyEn(FOTO_PROD, "anon_update_usuarios_permisivo"));
  assert.match(r, /^GRANT UPDATE ON TABLE public\.usuarios TO anon, authenticated;/m);
  assert.doesNotMatch(r, /^GRANT[^;]*(DELETE|TRUNCATE)/m, "DELETE/TRUNCATE no se restauran (quedan solo comentados)");
});

// ═══════════════ Rollbacks: nunca más permisos que antes de su migración ═══════════════
test("rollbacks: los únicos GRANT son los del estado previo (sin ALL, sin PUBLIC, sin GRANT OPTION, sin roles extra)", () => {
  const permitidos = {
    C2: ["GRANT UPDATE ON TABLE public.usuarios TO anon, authenticated"],
    C3: [], C5A: [], C5B: [],
    C4: ["GRANT SELECT ON TABLE public.usuarios TO anon, authenticated"],
  };
  for (const [k, esperado] of Object.entries(permitidos)) {
    const r = rollback(k);
    assert.deepEqual([...r.matchAll(/^\s*(GRANT [^;]*);/gm)].map((m) => m[1].replace(/\s+/g, " ")), esperado, k);
    // (CREATE POLICY … TO public de viaje_evidencias_insert es el texto ORIGINAL de producción: no es un GRANT.)
    assert.doesNotMatch(r, /GRANT ALL|GRANT [^;]*TO PUBLIC|GRANT [^;]*WITH GRANT OPTION|TO service_role|SECURITY DEFINER/i, k);
  }
});
test("rollbacks C2, C3 y C4: guarda que solo actúa sobre el estado que deja su migración y aborta en cualquier otro", () => {
  for (const k of ["C2", "C3", "C4"]) {
    const r = rollback(k);
    assert.match(r, /RAISE EXCEPTION 'Rollback C\d ABORTADO/, `${k}: aborta ante un estado inesperado`);
    assert.match(r, /No hay nada que revertir/, `${k}: no hace nada si ya está revertido`);
    assert.match(r, /estado posterior a C\d confirmado/, `${k}: solo actúa sobre el estado posterior a su migración`);
  }
  assert.match(rollback("C3"), /condicion = '\(COALESCE\(rol, ''''::text\) <> ''admin''::text\)'/, "C3: compara con la condición EXACTA que deja la migración");
});

// ═══════════════ C3 ═══════════════
test("C3: altera SOLO la condición de anon_select_usuarios para excluir admins; el rollback vuelve a true", () => {
  assert.match(policyEn(FOTO_PROD, "anon_select_usuarios"), /for select to anon using \(true\)$/, "foto de producción: using (true)");
  const sql = migracion("C3");
  assert.match(sql, /ALTER POLICY "anon_select_usuarios" ON public\.usuarios\s+USING \(COALESCE\(rol, ''\) <> 'admin'\);/);
  assert.match(sql, /condicion = 'true'/, "la guarda confirma el estado previo");
  assert.match(rollback("C3"), /ALTER POLICY "anon_select_usuarios" ON public\.usuarios\s+USING \(true\);/);
});

// ═══════════════ C4: las 12 columnas coinciden en TODOS los lugares ═══════════════
test("C4: columnas de usuarios del inventario = esquema de producción (01-schema.sql)", () => {
  const esquema = leer("docs/staging/sql/01-schema.sql");
  const bloque = /create table public\.usuarios \(([\s\S]*?)\n\);/.exec(esquema);
  assert.ok(bloque);
  const columnas = bloque[1].split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
  assert.deepEqual([...columnas].sort(), [...COLUMNAS_USUARIOS_TODAS].sort());
  for (const c of COLUMNAS_USUARIOS_ANON) assert.ok(COLUMNAS_USUARIOS_TODAS.includes(c), c);
});
test("C4: GRANT de la migración, arrays de guarda/verificación, REVOKE del rollback y VERIFICAR-ESTADO-POSTERIOR usan las MISMAS 12 columnas", () => {
  const esperado = [...COLUMNAS_USUARIOS_ANON].sort();
  const sql = migracion("C4");
  const grant = /GRANT SELECT \(([^)]*)\)\s+ON TABLE public\.usuarios TO anon, authenticated;/.exec(sql);
  assert.ok(grant, "GRANT por columna a anon y authenticated (alcance aprobado)");
  assert.deepEqual(listaColumnas(grant[1]).sort(), esperado);
  const arrays = [...sql.matchAll(/permitidas constant text\[\] := ARRAY\[([^\]]*)\]/g)];
  assert.equal(arrays.length, 2);
  for (const a of arrays) assert.deepEqual(listaColumnas(a[1]).sort(), esperado);
  assert.match(sql, /^REVOKE SELECT ON TABLE public\.usuarios FROM anon, authenticated;/m);
  assert.equal([...sql.matchAll(/^GRANT /gm)].length, 1, "C4 tiene un único GRANT (el de las 12 columnas)");
  const rb = rollback("C4");
  assert.match(rb, /^GRANT SELECT ON TABLE public\.usuarios TO anon, authenticated;/m);
  const rev = /REVOKE SELECT \(([^)]*)\)\s+ON TABLE public\.usuarios FROM anon, authenticated;/.exec(rb);
  assert.ok(rev); assert.deepEqual(listaColumnas(rev[1]).sort(), esperado);
  assert.ok(rb.indexOf("GRANT SELECT ON TABLE") < rb.indexOf("REVOKE SELECT ("), "el rollback restaura primero el SELECT de tabla");
  const post = leer("docs/seguridad/fase0/VERIFICAR-ESTADO-POSTERIOR.sql");
  for (const m of post.matchAll(/columna (?:not )?in \(([^)]*)\)/g)) assert.deepEqual(listaColumnas(m[1]).sort(), esperado);
});

// ═══════════════ C5A / C5B: rollbacks idénticos a producción ═══════════════
test("C5A: elimina solo anon_insert_usuarios_no_admin; el rollback la recrea con el texto EXACTO de producción", () => {
  assert.deepEqual(sentenciasFueraDeDo(migracion("C5A")).filter((s) => /POLICY/.test(s)), ['DROP POLICY IF EXISTS "anon_insert_usuarios_no_admin" ON public.usuarios']);
  assert.equal(policyEn(rollback("C5A"), "anon_insert_usuarios_no_admin"), policyEn(FOTO_PROD, "anon_insert_usuarios_no_admin"));
});
test("C5B: elimina solo los dos INSERT; el rollback los recrea con el texto EXACTO de producción; SELECT/UPDATE intactos", () => {
  assert.deepEqual(sentenciasFueraDeDo(migracion("C5B")).filter((s) => /POLICY/.test(s)), [
    'DROP POLICY IF EXISTS "viaje_evidencias_insert" ON public.viaje_evidencias',
    'DROP POLICY IF EXISTS "permitir insertar paradas anon y authenticated" ON public.paradas_viaje',
  ]);
  for (const n of ["viaje_evidencias_insert", "permitir insertar paradas anon y authenticated"]) assert.equal(policyEn(rollback("C5B"), n), policyEn(FOTO_PROD, n));
  for (const n of ["permitir leer paradas anon y authenticated", "permitir actualizar paradas anon y authenticated", "viaje_evidencias_select"]) {
    assert.doesNotMatch(migracion("C5B"), new RegExp(`DROP POLICY IF EXISTS "${n}"`));
  }
});

// ═══════════════ Verificaciones de catálogo: solo lectura ═══════════════
for (const f of ["VERIFICAR-ESTADO-PREVIO.sql", "VERIFICAR-ESTADO-POSTERIOR.sql"]) {
  test(`${f}: cumple el auditor de solo lectura (R1–R6) y cubre todas las medidas`, () => {
    const sql = leer(`docs/seguridad/fase0/${f}`);
    const r = auditar(sql);
    assert.equal(r.ok, true, r.errores.join("\n"));
    for (const k of ["BASE", "C2", "C3", "C4", "C5A", "C5B", "CONTROL"]) assert.match(sql, new RegExp(`'${k}'`), k);
  });
}

// ═══════════════ Inventario de consultas anon del navegador = código real ═══════════════
function archivosApp(dir = join(RAIZ, "app"), out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "api" && n !== "node_modules") archivosApp(p, out); }
    else if (/\.(ts|tsx)$/.test(n) && !/\.test\./.test(n)) out.push(p);
  }
  return out;
}
const rel = (p) => relative(RAIZ, p).split(sep).join("/");
const importaClienteAnon = (src) => /from\s+["'][./]*(?:\.\.\/)*lib\/supabase["']/.test(src) || /from\s+["']@\/app\/lib\/supabase["']/.test(src);

/** Extrae las consultas a TABLAS (no Storage) de un archivo que usa el cliente anon. */
function consultasDelCodigo(archivo, src) {
  const res = [];
  for (const m of src.matchAll(/\.from\(\s*["']([a-z_]+)["']\s*\)/g)) {
    if (/storage\s*$/.test(src.slice(Math.max(0, m.index - 40), m.index))) continue; // supabase.storage.from("bucket")
    const resto = src.slice(m.index + m[0].length);
    const fin = Math.min(...[resto.indexOf(";"), resto.search(/supabase\s*\./), resto.indexOf(".then(")].filter((i) => i >= 0), resto.length);
    const cadena = resto.slice(0, fin);
    const update = /\.update\(\s*\{([^}]*)\}/.exec(cadena);
    const sel = /\.select\(\s*["']([^"']*)["']/.exec(cadena);
    res.push({
      archivo, tabla: m[1], op: update ? "update" : "select",
      columnas: update ? null : (sel ? sel[1].replace(/\s+/g, "") : "*"),
      cambios: update ? [...update[1].matchAll(/(\w+)\s*:/g)].map((x) => x[1]) : null,
      filtros: [...cadena.matchAll(/\.(eq|in)\(\s*["']([a-z_]+)["']/g)].map((x) => `${x[1]}:${x[2]}`),
      orden: (/\.order\(\s*["']([a-z_]+)["']/.exec(cadena) ?? [])[1] ?? null,
      single: /\.single\(\)/.test(cadena),
    });
  }
  return res;
}
const clave = (q) => [q.archivo, q.tabla, q.op, q.op === "update" ? [...q.cambios].sort().join(",") : q.columnas,
  q.filtros.join("&"), q.orden ?? "", q.single ? "single" : ""].join("|");
const claveInventario = (q) => clave({ ...q, columnas: q.columnas ?? null, filtros: q.filtros.map((f) => `${f.t}:${f.col}`), orden: q.orden ?? null, single: !!q.single });

const DEL_CODIGO = archivosApp().flatMap((p) => {
  const src = readFileSync(p, "utf8");
  return importaClienteAnon(src) ? consultasDelCodigo(rel(p), src) : [];
});

test("inventario: cada archivo del navegador que consulta TABLAS con la anon está en ARCHIVOS_CLIENTE_ANON", () => {
  assert.deepEqual([...new Set(DEL_CODIGO.map((q) => q.archivo))].sort(), [...ARCHIVOS_CLIENTE_ANON].sort());
});
test("inventario: las consultas anon del código y las de CONSULTAS son exactamente las mismas", () => {
  const codigo = new Set(DEL_CODIGO.map(clave));
  const inventario = new Set(CONSULTAS_VIGENTES.map(claveInventario));
  const faltan = [...codigo].filter((k) => !inventario.has(k));
  const sobran = [...inventario].filter((k) => !codigo.has(k));
  assert.deepEqual({ faltanEnElInventario: faltan, sobranEnElInventario: sobran }, { faltanEnElInventario: [], sobranEnElInventario: [] },
    "actualizar scripts/staging/smoke/consultas-anon-frontend.mjs (y revisar si afecta a C2–C5)");
});
test("C4 + cierre 2026-12-07: ningún componente lee de usuarios con la anon nombre, teléfono, batería ni otra columna fuera de las vigentes", () => {
  const usuarios = DEL_CODIGO.filter((q) => q.tabla === "usuarios");
  assert.ok(usuarios.length >= 4);
  for (const q of usuarios) {
    assert.equal(q.op, "select", `${q.archivo}: el navegador NO debe escribir usuarios (C2)`);
    assert.notEqual(q.columnas, "*", `${q.archivo}: select=* en usuarios fallaría tras C4`);
    for (const c of [...q.columnas.split(","), ...q.filtros.map((f) => f.split(":")[1])]) {
      assert.ok(COLUMNAS_USUARIOS_ANON_VIGENTES.includes(c), `${q.archivo}: usuarios.${c} no está entre las columnas que la anon sigue leyendo`);
    }
  }
});
test("C5A/C5B: el navegador no inserta en usuarios, viaje_evidencias ni paradas_viaje con la anon", () => {
  for (const p of archivosApp()) {
    const src = readFileSync(p, "utf8");
    if (!importaClienteAnon(src)) continue;
    for (const m of src.matchAll(/\.from\(\s*["'](usuarios|viaje_evidencias|paradas_viaje)["']\s*\)\s*\.(insert|upsert)\(/g)) {
      assert.fail(`${rel(p)}: ${m[2]} anon en ${m[1]}`);
    }
  }
});
