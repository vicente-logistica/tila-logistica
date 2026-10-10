import test from "node:test";
import assert from "node:assert/strict";
import { requerirSesion } from "./requerirSesion.ts";
import { firmarSesion, NOMBRE_COOKIE_SESION } from "./sesion.ts";

// requerirSesion: identidad ESTRICTA para las rutas nuevas. x-user-id nunca alcanza, en NINGÚN modo global.
const SECRETO = "s".repeat(40);
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const req = (headers = {}, method = "GET") => new Request("https://tila-logistica.vercel.app/api/empresa/x", { method, headers });
const cookie = (uid, op = {}) => `${NOMBRE_COOKIE_SESION}=${firmarSesion(uid, { env: { TILA_SESSION_SECRET: SECRETO }, ...op })}`;

for (const modo of [undefined, "legacy", "dual", "strict"]) {
  const env = { TILA_SESSION_SECRET: SECRETO, ...(modo ? { TILA_AUTH_MODE: modo } : {}) };
  test(`modo global ${modo ?? "(sin definir)"}: x-user-id solo → 401; cookie válida → su usuario; header ajeno se ignora`, () => {
    const soloHeader = requerirSesion(req({ "x-user-id": A }), env);
    assert.equal(soloHeader.ok, false); assert.equal(soloHeader.status, 401);
    const conCookie = requerirSesion(req({ cookie: cookie(A) }), env);
    assert.deepEqual(conCookie, { ok: true, userId: A });
    const mezcla = requerirSesion(req({ cookie: cookie(A), "x-user-id": B }), env);
    assert.deepEqual(mezcla, { ok: true, userId: A }, "manda la sesión firmada, nunca el header");
  });
}

test("cookie con firma alterada, vencida o de alcance 'registro' → 401", () => {
  const env = { TILA_SESSION_SECRET: SECRETO };
  const valida = firmarSesion(A, { env });
  const alterada = valida.slice(0, -2) + (valida.endsWith("AA") ? "BB" : "AA");
  assert.equal(requerirSesion(req({ cookie: `${NOMBRE_COOKIE_SESION}=${alterada}` }), env).ok, false);
  const vencida = firmarSesion(A, { env, ahora: Date.parse("2020-01-01"), ttlSeg: 60 });
  assert.equal(requerirSesion(req({ cookie: `${NOMBRE_COOKIE_SESION}=${vencida}` }), env).body?.motivo, "sesion_expirada");
  const registro = firmarSesion(A, { env, alcance: "registro" });
  assert.equal(requerirSesion(req({ cookie: `${NOMBRE_COOKIE_SESION}=${registro}` }), env).body?.motivo, "alcance_insuficiente");
});

test("firmada con OTRO secreto → 401 (no se puede fabricar una sesión)", () => {
  const ajena = firmarSesion(A, { env: { TILA_SESSION_SECRET: "x".repeat(40) } });
  assert.equal(requerirSesion(req({ cookie: `${NOMBRE_COOKIE_SESION}=${ajena}` }), { TILA_SESSION_SECRET: SECRETO }).ok, false);
});

test("sin TILA_SESSION_SECRET → 401 config_incompleta, aunque venga x-user-id (nunca cae al header)", () => {
  const r = requerirSesion(req({ "x-user-id": A, cookie: cookie(A) }), {});
  assert.equal(r.ok, false); assert.equal(r.body.motivo, "config_incompleta");
});

test("POST con cookie desde otro origen (CSRF) → 401; mismo origen → ok; Bearer → ok", () => {
  const env = { TILA_SESSION_SECRET: SECRETO };
  assert.equal(requerirSesion(req({ cookie: cookie(A), origin: "https://evil.example" }, "POST"), env).ok, false);
  assert.deepEqual(requerirSesion(req({ cookie: cookie(A), origin: "https://tila-logistica.vercel.app", host: "tila-logistica.vercel.app" }, "POST"), env), { ok: true, userId: A });
  const bearer = firmarSesion(A, { env });
  assert.deepEqual(requerirSesion(req({ authorization: `Bearer ${bearer}` }, "POST"), env), { ok: true, userId: A });
});
