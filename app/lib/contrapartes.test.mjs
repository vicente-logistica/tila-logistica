import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { procesarContrapartes, COLUMNAS_CHOFER_PARA_CLIENTE } from "./contrapartesServidor.ts";

// Base falsa: usuarios y cargas en memoria; registra qué columnas se piden.
const ID = {
  admin: "00000000-0000-4000-8000-000000000001", cli1: "00000000-0000-4000-8000-000000000002",
  cli2: "00000000-0000-4000-8000-000000000003", ch1: "00000000-0000-4000-8000-000000000004",
  ch2: "00000000-0000-4000-8000-000000000005", bloq: "00000000-0000-4000-8000-000000000006",
};
const persona = (id, rol, extra = {}) => ({ id, rol, nombre: `N-${rol}`, telefono: `T-${id.slice(-1)}`, email: "x@y", dni: "1",
  password: "h", eliminado: false, estado_aprobacion: "aprobado", bateria_nivel: 50, bateria_cargando: false, ultima_senal_at: null,
  online: true, vehiculo: "Camioneta", tipo_vehiculo: "camioneta", vehiculo_activo_id: 7, ...extra });
function db() {
  const T = {
    usuarios: [persona(ID.admin, "admin"), persona(ID.cli1, "cliente"), persona(ID.cli2, "cliente"), persona(ID.ch1, "chofer"),
      persona(ID.ch2, "chofer"), persona(ID.bloq, "cliente", { estado_aprobacion: "bloqueado" })],
    cargas: [{ id: 1, cliente_id: ID.cli1, chofer_id: ID.ch1 }, { id: 2, cliente_id: ID.cli2, chofer_id: ID.ch2 },
      { id: 3, cliente_id: ID.cli1, chofer_id: null }, { id: 4, cliente_id: ID.bloq, chofer_id: ID.ch1 }],
  };
  const pedidas = [];
  return {
    pedidas,
    from(t) {
      const q = { cols: "*", f: [] };
      const run = () => {
        pedidas.push({ t, cols: q.cols });
        const filas = T[t].filter((r) => q.f.every(([c, vs]) => vs.map(String).includes(String(r[c]))));
        const proy = filas.map((r) => Object.fromEntries(q.cols.split(",").map((c) => c.trim()).map((c) => [c, r[c]])));
        return { data: q.uno ? proy[0] ?? null : proy, error: null };
      };
      const api = {
        select(c) { q.cols = c; return api; }, eq(c, v) { q.f.push([c, [v]]); return api; },
        in(c, vs) { q.f.push([c, vs]); return api; }, maybeSingle() { q.uno = true; return Promise.resolve(run()); },
        then(a, b) { return Promise.resolve(run()).then(a, b); },
      };
      return api;
    },
  };
}

test("cliente: ve al chofer SOLO de sus viajes, con las columnas del panel; nunca email, dni ni password", async () => {
  const r = await procesarContrapartes(db(), ID.cli1, "1,2,3,4,999");
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.porCarga), ["1"]);
  assert.deepEqual(Object.keys(r.body.porCarga["1"]).sort(), [...COLUMNAS_CHOFER_PARA_CLIENTE].sort());
  assert.equal(r.body.porCarga["1"].id, ID.ch1);
  assert.equal(r.body.usuario_id, ID.cli1);
});
test("chofer: ve nombre y teléfono del cliente SOLO de sus viajes", async () => {
  const r = await procesarContrapartes(db(), ID.ch2, "1,2");
  assert.deepEqual(r.body.porCarga, { 2: { id: ID.cli2, nombre: "N-cliente", telefono: "T-3" } });
});
test("admin: nombre y batería del chofer de cualquier viaje; sin teléfono", async () => {
  const r = await procesarContrapartes(db(), ID.admin, "1,2,3");
  assert.deepEqual(Object.keys(r.body.porCarga).sort(), ["1", "2"]);
  assert.deepEqual(Object.keys(r.body.porCarga["2"]).sort(), ["bateria_cargando", "bateria_nivel", "id", "nombre", "ultima_senal_at"]);
});
test("ajenos, inexistentes, bloqueados e ids inválidos", async () => {
  assert.deepEqual((await procesarContrapartes(db(), ID.cli2, "1,3")).body.porCarga, {});
  assert.equal((await procesarContrapartes(db(), "00000000-0000-4000-8000-0000000000ff", "1")).status, 401);
  assert.equal((await procesarContrapartes(db(), "no-uuid", "1")).status, 401);
  assert.equal((await procesarContrapartes(db(), ID.bloq, "4")).status, 403);
  assert.equal((await procesarContrapartes(db(), ID.cli1, "1,abc")).status, 400);
  assert.equal((await procesarContrapartes(db(), ID.cli1, Array.from({ length: 201 }, (_, i) => i + 1).join(","))).status, 400);
});
test("nunca pide columnas sensibles ni select=*", async () => {
  const d = db();
  for (const u of [ID.cli1, ID.ch1, ID.admin]) await procesarContrapartes(d, u, "1,2,3,4");
  for (const p of d.pedidas) {
    assert.notEqual(p.cols, "*");
    assert.doesNotMatch(p.cols, /\b(email|password|dni|cuit|cuit_cuil|alias_cbu_cvu)\b/);
  }
});
test("la ruta exige sesión firmada (requerirSesion), no el header x-user-id", () => {
  const ruta = readFileSync(new URL("../api/usuarios/contrapartes/route.ts", import.meta.url), "utf8");
  assert.match(ruta, /requerirSesion\(req\)/);
  assert.doesNotMatch(ruta, /x-user-id"\)|resolverUsuario/);
});
test("los cuatro paneles ya no leen usuarios con la clave pública", () => {
  for (const f of ["../admin/page.tsx", "../panel-cliente/page.tsx", "../components/historial-chofer.tsx", "../components/historial-cliente.tsx"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from\(\s*["']usuarios["']\s*\)/, f);
    assert.match(src, /leerContrapartes\(/, f);
  }
});
test("migración P1: solo REVOKE de las 5 columnas, con guarda y verificación; el lote 4 la contiene con guarda de identidad", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261207_usuarios_cerrar_datos_personales_anon.sql", import.meta.url), "utf8")
    .split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
  const fuera = sql.replace(/DO \$(\w+)\$[\s\S]*?\$\1\$;/g, "").split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  assert.deepEqual(fuera, ["BEGIN", "REVOKE SELECT (nombre, telefono, bateria_nivel, bateria_cargando, ultima_senal_at) ON TABLE public.usuarios FROM anon, authenticated", "COMMIT"]);
  const lote = readFileSync(new URL("../../docs/seguridad/lotes/LOTE-PRODUCCION-4-DATOS-PERSONALES.sql", import.meta.url), "utf8");
  assert.ok(lote.indexOf("$identidad$") < lote.indexOf("REVOKE SELECT ("));
  assert.match(lote, /backup\\_%\\_20260614/);
});
