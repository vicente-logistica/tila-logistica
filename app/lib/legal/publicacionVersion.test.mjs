import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSIONES_LEGALES } from "../versiones-legales.ts";
import { cargarVersion, armarSql, verificarTextoPublicable } from "../../../scripts/legal/generar-migracion-version.mjs";

const leer = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const VERSION = VERSIONES_LEGALES.terminos;

test("las tres versiones vigentes son la misma y la usan las páginas públicas y DOCUMENTOS_VIGENTES", () => {
  assert.deepEqual(new Set(Object.values(VERSIONES_LEGALES)).size, 1);
  const vigentes = leer("./vigentes.ts");
  for (const carpeta of ["terminos", "privacidad", "contrato-transportista"]) {
    assert.match(vigentes, new RegExp(`/${carpeta}/v${VERSION}"`));
  }
  assert.match(leer("../../terminos/page.tsx"), new RegExp(`terminos/v${VERSION}"`));
  assert.match(leer("../../privacidad/page.tsx"), new RegExp(`privacidad/v${VERSION}"`));
  assert.match(leer("../../contrato-transportista/page.tsx"), new RegExp(`contrato-transportista/v${VERSION}"`));
});

// BARRERA DE PUBLICACIÓN: falla mientras los documentos vigentes tengan marcadores «…» (CUIT, domicilio) sin completar.
test("los documentos vigentes no tienen datos societarios pendientes ni marcadores sin completar", async () => {
  const docs = await cargarVersion(VERSION);
  const problemas = docs.flatMap((d) => verificarTextoPublicable(d.documento).map((p) => `${d.ruta}: ${p}`));
  assert.deepEqual(problemas, []);
  for (const d of docs) assert.match(d.documento.contenido, /MSV TECNOLOGIA S\.A\.S\./);
});

test("los documentos vigentes incluyen chat (conductas, denuncia, bloqueo) y eliminación de cuenta", async () => {
  const docs = Object.fromEntries((await cargarVersion(VERSION)).map((d) => [d.tipo, d.documento.contenido]));
  assert.match(docs.terminos, /Conductas prohibidas en el chat/);
  assert.match(docs.terminos, /Denuncia y bloqueo/);
  assert.match(docs.terminos, /tila-logistica\.vercel\.app\/eliminar-cuenta/);
  assert.match(docs.privacidad, /5 días hábiles/);
  assert.match(docs.privacidad, /tila-logistica\.vercel\.app\/eliminar-cuenta/);
  assert.match(docs.privacidad, /enlace firmado/);
  assert.doesNotMatch(docs.privacidad, /no de un mecanismo de autenticación adicional/);
  assert.match(docs.contrato_transportista, /Sección 13 de los Términos/);
});

test("verificarTextoPublicable detecta marcadores y datos pendientes", () => {
  assert.equal(verificarTextoPublicable({ titulo: "T", contenido: "CUIT: «CUIT»" }).length, 1);
  assert.equal(verificarTextoPublicable({ titulo: "T", contenido: "Razón social: pendiente de constitución" }).length, 1);
  assert.equal(verificarTextoPublicable({ titulo: "T", contenido: "CUIT: 30-00000000-0" }).length, 0);
});

test("la migración generada publica en una sola transacción: borrador → reemplaza la anterior → vigente, con guardas", () => {
  const docs = [
    { tipo: "terminos", ruta: "app/lib/legal/terminos/v2099-01.ts", hash: "a".repeat(64) },
    { tipo: "privacidad", ruta: "app/lib/legal/privacidad/v2099-01.ts", hash: "b".repeat(64) },
    { tipo: "contrato_transportista", ruta: "app/lib/legal/contrato-transportista/v2099-01.ts", hash: "c".repeat(64) },
  ];
  const sql = armarSql("2099-01", docs);
  const codigo = sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
  assert.equal((codigo.match(/^BEGIN;/gm) ?? []).length, 1);
  assert.equal((codigo.match(/^COMMIT;/gm) ?? []).length, 1);
  const pos = (re) => codigo.search(re);
  assert.ok(pos(/L1 ABORTADO/) < pos(/'borrador' FROM _l1_nuevos/));
  assert.ok(pos(/'borrador' FROM _l1_nuevos/) < pos(/SET estado = 'reemplazado'/));
  assert.ok(pos(/SET estado = 'reemplazado'/) < pos(/SET estado = 'vigente'/));
  assert.ok(pos(/SET estado = 'vigente'/) < pos(/L1 REVERTIDO/));
  for (const d of docs) assert.ok(codigo.includes(`('${d.tipo}', '${d.hash}', '${d.ruta}')`));
  assert.doesNotMatch(codigo, /\bDELETE\b|\bDROP TABLE\b|\bTRUNCATE\b/i);
  assert.match(codigo, /ON CONFLICT \(tipo_documento, version\) DO NOTHING/);
});
