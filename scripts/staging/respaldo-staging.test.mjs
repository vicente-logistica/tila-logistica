import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { parsearArgs, validarDestino } from "./respaldo-staging.mjs";

test("respaldo: exige destino y confirmación salvo en --plan; rechaza argumentos desconocidos", () => {
  assert.deepEqual(parsearArgs(["--plan"]).errores, []);
  assert.equal(parsearArgs([]).errores.length, 2);
  assert.ok(parsearArgs(["--plan", "--borrar"]).errores.some((e) => e.includes("--borrar")));
  const ok = parsearArgs(["--destino=C:/respaldos", "--confirmar=x.supabase.co"]);
  assert.deepEqual([ok.destino, ok.confirmar, ok.errores.length], ["C:/respaldos", "x.supabase.co", 0]);
});

test("respaldo: el destino debe ser absoluto y estar FUERA del repositorio (ni la raíz ni subcarpetas ni worktrees)", () => {
  const raiz = join("C:", "repo");
  assert.match(validarDestino("relativo/x", raiz), /absoluta/);
  assert.match(validarDestino(raiz, raiz), /DENTRO/);
  assert.match(validarDestino(join(raiz, "respaldos"), raiz), /DENTRO/);
  assert.match(validarDestino(join(raiz, ".claude", "worktrees", "w", "x"), raiz), /DENTRO/);
  assert.equal(validarDestino(join("C:", "respaldos"), raiz), null);
  assert.equal(validarDestino(join("C:", "repo-respaldos"), raiz), null);
});
