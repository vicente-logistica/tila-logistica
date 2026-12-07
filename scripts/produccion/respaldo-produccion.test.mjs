import test from "node:test";
import assert from "node:assert/strict";
import { validarOrigenProduccion, HOST_PRODUCCION } from "./respaldo-produccion.mjs";
import { validarDestino } from "../staging/respaldo-staging.mjs";

test("solo acepta la URL https de producción", () => {
  assert.equal(validarOrigenProduccion(`https://${HOST_PRODUCCION}`), null);
  assert.match(validarOrigenProduccion("https://givvbdfieqobcpjuecgt.supabase.co"), /no es la de producción/);
  assert.match(validarOrigenProduccion(`http://${HOST_PRODUCCION}`), /no es la de producción/);
  assert.match(validarOrigenProduccion(""), /inválida/);
});

test("el destino del respaldo no puede estar dentro del repositorio", () => {
  assert.match(validarDestino("C:/repo/respaldos", "C:/repo"), /DENTRO/);
  assert.equal(validarDestino("C:/fuera/respaldos", "C:/repo"), null);
});
