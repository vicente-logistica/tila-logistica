import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LOTES, MIGRACIONES, armarLote } from "../../scripts/produccion/armar-lotes.mjs";

const leerMigracion = (archivo) => {
  const ruta = fileURLToPath(new URL(`../migrations/${archivo}`, import.meta.url));
  // L1 se genera cuando estén los datos societarios: para la prueba de estructura alcanza un sustituto.
  if (!existsSync(ruta)) return `-- ${archivo} (sustituto de prueba)\nBEGIN;\nSELECT 1;\nCOMMIT;`;
  return readFileSync(ruta, "utf8").replace(/\r\n/g, "\n");
};
const sinComentarios = (s) => s.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
const lote = (archivo) => LOTES.find((l) => l.archivo === archivo);
const produccion = LOTES.filter((l) => l.entorno === "produccion");

test("producción: cada migración pendiente va en exactamente un lote, en el orden del plan (C2 ya está aplicada)", () => {
  const orden = produccion.flatMap((l) => l.ids);
  assert.deepEqual(orden, ["S5", "E1", "E2", "M1", "L1", "C3", "C4", "C5A", "C5B", "S1", "S2", "S3", "S4", "S6", "S7"]);
  assert.equal(new Set(orden).size, orden.length);
  assert.ok(!orden.includes("C2"));
});

test("el lote 1 (antes del código) solo agrega: no cierra accesos que el código actual de producción usa", () => {
  const sql = sinComentarios(armarLote(lote("LOTE-PRODUCCION-1-ADITIVO.sql"), leerMigracion));
  assert.doesNotMatch(sql, /DROP POLICY/i);
  assert.doesNotMatch(sql, /ALTER PUBLICATION/i);
  assert.doesNotMatch(sql, /storage\.buckets/i);
  assert.doesNotMatch(sql, /REVOKE[^;]*ON (TABLE )?public\.(usuarios|cargas|vehiculos|documentacion_chofer|viaje_evidencias|paradas_viaje|mensajes_viaje)\b/i);
  assert.doesNotMatch(sql, /\bTRUNCATE\b|\bDROP TABLE\b/i);
  // E2 define funciones de anonimización y purga con DELETE en su cuerpo (no se ejecutan al aplicar el lote).
  for (const id of ["S5", "E1", "M1", "L1"]) {
    assert.doesNotMatch(sinComentarios(leerMigracion(MIGRACIONES[id])), /\bDELETE FROM\b/i, `${id} no borra filas`);
  }
});

test("los lotes de producción abortan fuera de producción y el de staging aborta en producción", () => {
  for (const l of LOTES) {
    const sql = armarLote(l, leerMigracion);
    const guarda = sql.indexOf("$identidad$");
    assert.ok(guarda > 0 && guarda < sql.indexOf("BEGIN;"), `${l.archivo}: la guarda va antes de la primera transacción`);
    if (l.entorno === "produccion") {
      assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_class[^)]*backup\\_%\\_20260614'\) THEN/);
      assert.match(sql, /imbtepvdscdtpxkleihi/);
    } else {
      assert.match(sql, /IF EXISTS \(SELECT 1 FROM pg_class[^)]*backup\\_%\\_20260614'\) THEN/);
      assert.match(sql, /givvbdfieqobcpjuecgt/);
    }
  }
});

test("cada lote incluye las migraciones literalmente, una transacción por migración", () => {
  for (const l of LOTES) {
    const sql = armarLote(l, leerMigracion);
    for (const id of l.ids) assert.ok(sql.includes(leerMigracion(MIGRACIONES[id]).trim()), `${l.archivo} incluye ${id}`);
    const codigo = sinComentarios(sql);
    assert.equal((codigo.match(/^BEGIN;/gm) ?? []).length, l.ids.length);
    assert.equal((codigo.match(/^COMMIT;/gm) ?? []).length, l.ids.length);
    assert.match(sql, new RegExp(`SELECT '${l.nombre} OK`));
  }
});

test("los lotes ya generados en docs/seguridad/lotes coinciden con las migraciones actuales", () => {
  for (const l of LOTES) {
    const ruta = fileURLToPath(new URL(`../../docs/seguridad/lotes/${l.archivo}`, import.meta.url));
    if (!existsSync(ruta)) continue; // se generan cuando existe L1
    assert.equal(readFileSync(ruta, "utf8").replace(/\r\n/g, "\n"), armarLote(l, leerMigracion), `${l.archivo} desactualizado: regenerar`);
  }
});
