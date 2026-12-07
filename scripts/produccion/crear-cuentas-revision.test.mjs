import test from "node:test";
import assert from "node:assert/strict";
import { validarArgs } from "./crear-cuentas-revision.mjs";

const env = { REVISION_CLAVE_CLIENTE: "clave-cliente-123", REVISION_CLAVE_TRANSPORTISTA: "clave-transp-456", REVISION_ADMIN_EMAIL: "a@b.c",
  REVISION_ADMIN_CLAVE: "x", NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "k" };

test("exige base conocida y --confirmar con su host exacto", () => {
  assert.deepEqual(validarArgs(["--base=https://tila-logistica.vercel.app", "--confirmar=tila-logistica.vercel.app"], env).errores, []);
  assert.equal(validarArgs(["--base=https://otro.vercel.app", "--confirmar=otro.vercel.app"], env).errores.length, 1);
  assert.equal(validarArgs(["--base=https://tila-logistica.vercel.app", "--confirmar=127.0.0.3:3133"], env).errores.length, 1);
  assert.deepEqual(validarArgs(["--base=http://127.0.0.3:3133", "--confirmar=127.0.0.3:3133"], env).errores, []);
});

test("contraseñas: obligatorias, de 12 o más caracteres y distintas entre sí", () => {
  const args = ["--base=http://127.0.0.3:3133", "--confirmar=127.0.0.3:3133"];
  assert.equal(validarArgs(args, { ...env, REVISION_CLAVE_CLIENTE: "corta" }).errores.length, 1);
  assert.equal(validarArgs(args, { ...env, REVISION_CLAVE_TRANSPORTISTA: env.REVISION_CLAVE_CLIENTE }).errores.length, 1);
  assert.ok(validarArgs(args, {}).errores.length >= 6);
});
