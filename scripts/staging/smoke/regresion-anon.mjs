// Regresión de la clave anon para la Fase 0 de seguridad (contención C2–C5) — SOLO contra un Supabase de STAGING.
// Procedimiento completo: docs/seguridad/03-FASE0-CONTENCION.md
//
//   R01–R24 : cada consulta que el navegador hace con la anon (scripts/staging/smoke/consultas-anon-frontend.mjs).
//             Deben SEGUIR funcionando con cualquier combinación de medidas aplicadas.
//   X…      : lo que cada medida cierra. Para las medidas declaradas en --aplicadas, debe estar CERRADO;
//             para las no declaradas, se comprueba que sigue ABIERTO (así se detecta un --aplicadas equivocado).
//
// ESTADO: escrito y probado SOLO de forma local (Supabase falso en memoria, regresion-anon.test.mjs). NUNCA se ejecutó
// contra ninguna base.
//
// Uso (las claves SOLO por variables de entorno; nunca por argumentos):
//   node scripts/staging/smoke/regresion-anon.mjs --listar                                   (no se conecta a nada)
//   node --env-file=.env.staging scripts/staging/smoke/regresion-anon.mjs --aplicadas=ninguna
//   node --env-file=.env.staging scripts/staging/smoke/regresion-anon.mjs --aplicadas=C2,C3,C4 [--escrituras]
// Variables: TILA_ENTORNO=staging · TILA_STAGING_SUPABASE_REF · STAGING_SUPABASE_URL · STAGING_ANON_KEY · STAGING_SERVICE_ROLE_KEY
//            TILA_REGRESION_ESCRITURAS=<ref de staging>   (obligatoria con --escrituras: segunda confirmación)
//            TILA_REGRESION_INCIDENTES_DIR                 (opcional; por defecto <tmp del sistema>/tila-regresion-anon)
//
// Guardas (TODAS deben pasar o no se ejecuta NADA):
//   1. Configuración validada antes de crear cualquier cliente (la misma de V3: TILA_ENTORNO=staging, URL exacta
//      https://<ref>.supabase.co, ref declarado, nunca el ref/host de producción, claves con el rol y proyecto correctos).
//   2. Huella de staging, leída con la service_role ANTES de cualquier prueba:
//        · NO existe la tabla backup_usuarios_20260614 (existe en producción, nunca en staging);
//        · TODOS los usuarios tienen email @tila-staging.invalid (en producción hay usuarios reales) y son ≤ 200;
//        · existe el admin ficticio del seed.
//   3. Escrituras (solo con --escrituras): además TILA_REGRESION_ESCRITURAS debe ser igual al ref de staging.
//      Sin eso las pruebas que escriben quedan en SKIP. Solo se intentan escrituras que la medida DEBE rechazar
//      (más R24, la única escritura anon que la app sigue usando, sobre una parada ficticia que se restaura).
//
// Incidente: si una escritura que debía fallar resulta PERMITIDA, la corrida se DETIENE en ese punto (no se ejecuta
// ninguna prueba más), se deshace exactamente lo escrito (por id + marcador de esta corrida, con la service_role), se
// deja constancia en un archivo JSON (y en pantalla) y el proceso termina con código 4.
//
// Códigos de salida: 0 todo PASS · 1 hay FAIL · 2 configuración/huella/semilla inválidas (no se probó nada) · 4 INCIDENTE.
import crypto from "node:crypto";
import os from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { validarConfig, definirSecretos, salida, redactar } from "./v3-anon.mjs";
import { CONSULTAS, COLUMNAS_USUARIOS_CERRADAS } from "./consultas-anon-frontend.mjs";

export const MEDIDAS = Object.freeze(["C2", "C3", "C4", "C5A", "C5B"]);
export const PREFIJO_MARCADOR = "REGRESION-ANON";
export const DOMINIO_STAGING = "@tila-staging.invalid";
export const TABLA_HUELLA_PRODUCCION = "backup_usuarios_20260614";
export const MAX_USUARIOS_STAGING = 200;

// ── Argumentos: nunca claves ───────────────────────────────────────────────────────────────────────────────────────────
export function parsearArgs(argv) {
  const r = { listar: false, ayuda: false, escrituras: false, aplicadas: null, errores: [] };
  for (const a of argv) {
    if (/^--(anon|key|clave|service|service-role|secret|token|password|apikey|url|ref|env)\b/i.test(a) || /eyJ|sb_(secret|publishable)_/.test(a)) {
      r.errores.push("Las claves y datos de conexión NO se aceptan por argumentos: solo por variables de entorno.");
      continue;
    }
    if (a === "--listar") r.listar = true;
    else if (a === "--ayuda" || a === "--help" || a === "-h") r.ayuda = true;
    else if (a === "--escrituras") r.escrituras = true;
    else if (a.startsWith("--aplicadas=")) {
      const v = a.slice(12).trim().toUpperCase();
      if (v === "NINGUNA") r.aplicadas = [];
      else {
        const lista = v.split(",").map((s) => s.trim()).filter(Boolean);
        const malas = lista.filter((m) => !MEDIDAS.includes(m));
        if (malas.length || !lista.length) r.errores.push(`--aplicadas: valores válidos ${MEDIDAS.join(", ")} o "ninguna".`);
        else r.aplicadas = [...new Set(lista)];
      }
    } else r.errores.push("Argumento no reconocido (el valor no se muestra). Usá --ayuda.");
  }
  if (!r.listar && !r.ayuda && r.aplicadas === null && !r.errores.length) {
    r.errores.push('Falta --aplicadas (p. ej. --aplicadas=ninguna o --aplicadas=C2,C3): hay que declarar qué medidas están aplicadas.');
  }
  return r;
}

/** Valida TODO antes de abrir conexiones. Con --escrituras exige la segunda confirmación por variable de entorno. */
export function validarConfigRegresion(env, args) {
  const v = validarConfig(env);
  const errores = [...v.errores];
  let escriturasHabilitadas = false;
  if (args.escrituras) {
    const conf = env.TILA_REGRESION_ESCRITURAS ?? "";
    if (!v.ok) errores.push("--escrituras: no se habilita porque la configuración es inválida.");
    else if (conf !== v.cfg.ref) errores.push("--escrituras exige TILA_REGRESION_ESCRITURAS igual al ref de staging (segunda confirmación).");
    else escriturasHabilitadas = true;
  }
  const ok = errores.length === 0;
  return { ok, errores, cfg: ok ? v.cfg : undefined, escriturasHabilitadas: ok && escriturasHabilitadas };
}

// ── Huella de staging (service_role, solo lectura) ─────────────────────────────────────────────────────────────────────
const errTxt = (r) => (!r ? "sin respuesta" : !r.error ? `sin error (HTTP ${r.status ?? "?"})` : `HTTP ${r.status ?? "?"} · código ${r.error.code ?? "?"} · ${String(r.error.message ?? "").slice(0, 100)}`);
const tablaInexistente = (r) => !!r?.error && (r.error.code === "PGRST205" || r.error.code === "42P01" || /could not find the table|does not exist/i.test(String(r.error.message ?? "")));

export async function verificarHuellaStaging(svc, D) {
  const motivos = [];
  const b = await svc.from(TABLA_HUELLA_PRODUCCION).select("id").limit(1);
  if (!b.error) motivos.push(`existe la tabla ${TABLA_HUELLA_PRODUCCION}: es la huella de PRODUCCIÓN.`);
  else if (!tablaInexistente(b)) motivos.push(`no se pudo comprobar la ausencia de ${TABLA_HUELLA_PRODUCCION} (${errTxt(b)}).`);

  const u = await svc.from("usuarios").select("id,email").limit(MAX_USUARIOS_STAGING + 1);
  if (u.error) motivos.push(`no se pudieron leer los usuarios con la service_role (${errTxt(u)}).`);
  else {
    if (u.data.length > MAX_USUARIOS_STAGING) motivos.push(`hay más de ${MAX_USUARIOS_STAGING} usuarios: no parece staging.`);
    const reales = u.data.filter((x) => typeof x.email !== "string" || !x.email.toLowerCase().endsWith(DOMINIO_STAGING)).length;
    if (reales) motivos.push(`${reales} usuario(s) con email fuera de ${DOMINIO_STAGING}: no es un staging limpio (¿producción?).`);
    const admin = u.data.find((x) => x.id === D.ID.admin);
    if (!admin || admin.email !== D.EMAIL("admin")) motivos.push("falta el admin ficticio del seed (aplicar el seed de staging antes).");
  }
  return { ok: motivos.length === 0, motivos };
}

// ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const pass = (esperado, observado) => ({ estado: "PASS", esperado, observado });
const fail = (esperado, observado) => ({ estado: "FAIL", esperado, observado });
const skip = (razon) => ({ estado: "SKIP", esperado: "-", observado: razon });
/** Ejecuta una operación de limpieza sin dejar que una excepción impida registrar el incidente. */
const seguro = async (fn) => { try { return await fn(); } catch (e) { return { data: null, error: { message: String(e?.message ?? e) } }; } };
const permisoDenegado = (r) => !!r?.error && (r.error.code === "42501" || /permission denied|row-level security/i.test(String(r.error.message ?? "")));

function construirConsulta(cliente, q, D) {
  let x = cliente.from(q.tabla).select(q.columnas);
  for (const f of q.filtros) x = f.t === "eq" ? x.eq(f.col, f.valor(D)) : x.in(f.col, f.valor(D));
  if (q.orden) x = x.order(q.orden, { ascending: true });
  if (q.single) x = x.single();
  return x;
}

/** Prueba R de lectura: sin error, al menos minFilas, y cada columna pedida presente en la respuesta. */
function pruebaLectura(q) {
  return {
    id: q.id, grupo: "R", medida: null, escribe: false,
    titulo: `${q.tabla}: ${q.columnas === "*" ? "select=*" : q.columnas} (${q.origen})`,
    async ejecutar(c) {
      const r = await construirConsulta(c.anon, q, c.D);
      const esperado = `sin error y ≥ ${q.minFilas(c.D)} fila(s) con las columnas pedidas`;
      if (r.error) return fail(esperado, errTxt(r));
      const filas = q.single ? (r.data ? [r.data] : []) : (r.data ?? []);
      if (filas.length < q.minFilas(c.D)) return fail(esperado, `${filas.length} fila(s)`);
      if (q.columnas !== "*") {
        const faltan = q.columnas.split(",").filter((col) => !(col in filas[0]));
        if (faltan.length) return fail(esperado, `faltan columnas en la respuesta: ${faltan.join(", ")}`);
      }
      return pass(esperado, `${filas.length} fila(s); columnas completas`);
    },
  };
}

/** R24: la única escritura anon que la app sigue haciendo (completar una parada). Se restaura siempre. */
function pruebaEscrituraPermitida(q) {
  return {
    id: q.id, grupo: "R", medida: null, escribe: true,
    titulo: `${q.tabla}: UPDATE ${q.cambios.join(",")} (${q.origen}) — debe seguir PERMITIDO`,
    async ejecutar(c) {
      const idParada = q.filtros[0].valor(c.D);
      const foto = await c.svc.from(q.tabla).select("id,estado,completada_at").eq("id", idParada);
      if (foto.error || !foto.data?.length) return skip(`no se pudo leer la parada ficticia #${idParada} (${errTxt(foto)})`);
      const original = foto.data[0];
      try {
        const r = await c.anon.from(q.tabla).update({ estado: "completada", completada_at: new Date().toISOString() }).eq("id", idParada).select("id");
        const esperado = "1 fila actualizada (la app lo necesita para completar paradas)";
        if (r.error) return fail(esperado, errTxt(r));
        return (r.data?.length ?? 0) === 1 ? pass(esperado, "1 fila actualizada; se restaura con la service_role") : fail(esperado, `${r.data?.length ?? 0} fila(s)`);
      } finally {
        let rest;
        try { rest = await c.svc.from(q.tabla).update({ estado: original.estado, completada_at: original.completada_at }).eq("id", idParada).select("id"); }
        catch (e) { rest = { error: { message: String(e?.message ?? e) } }; }
        if (rest.error || (rest.data?.length ?? 0) !== 1) c.avisos.push(`R24: NO se pudo restaurar la parada ficticia #${idParada} (estado original: ${original.estado}); reaplicar el seed de staging.`);
      }
    },
  };
}

// ── Pruebas X: lo que cada medida cierra ────────────────────────────────────────────────────────────────────────────────
export const PRUEBAS_X = [
  { id: "X-C3", grupo: "X", medida: "C3", escribe: false, titulo: "usuarios: la anon NO ve la fila del admin",
    async ejecutar(c, aplicada) {
      const r = await c.anon.from("usuarios").select("id").eq("id", c.D.ID.admin);
      if (r.error) return fail(aplicada ? "200 con 0 filas" : "200 con 1 fila", errTxt(r));
      const n = r.data.length;
      if (aplicada) return n === 0 ? pass("200 con 0 filas", "la fila del admin no es visible") : fail("200 con 0 filas", `${n} fila(s): el admin SIGUE visible`);
      return n === 1 ? pass("200 con 1 fila (C3 no aplicada)", "admin visible, como antes de C3") : fail("200 con 1 fila (C3 no aplicada)", `${n} fila(s): ¿C3 está aplicada y no se declaró?`);
    } },
  { id: "X-C4a", grupo: "X", medida: "C4", escribe: false, titulo: `usuarios: la anon NO lee ninguna de las ${COLUMNAS_USUARIOS_CERRADAS.length} columnas cerradas`,
    async ejecutar(c, aplicada) {
      const abiertas = [], cerradas = [], otros = [];
      for (const col of COLUMNAS_USUARIOS_CERRADAS) {
        const r = await c.anon.from("usuarios").select(col).eq("id", c.D.ID.chofer1);
        if (!r.error) abiertas.push(col); else if (permisoDenegado(r)) cerradas.push(col); else otros.push(`${col} (${errTxt(r)})`);
      }
      const obs = `cerradas ${cerradas.length} · legibles ${abiertas.length}${abiertas.length && aplicada ? ` (${abiertas.join(", ")})` : ""}${otros.length ? ` · otros errores: ${otros.join("; ")}` : ""} (valores NO impresos)`;
      if (aplicada) return cerradas.length === COLUMNAS_USUARIOS_CERRADAS.length ? pass("todas: permission denied (42501)", obs) : fail("todas: permission denied (42501)", obs);
      return abiertas.length === COLUMNAS_USUARIOS_CERRADAS.length ? pass("todas legibles (C4 no aplicada)", obs) : fail("todas legibles (C4 no aplicada)", `${obs}: ¿C4 está aplicada y no se declaró?`);
    } },
  { id: "X-C4b", grupo: "X", medida: "C4", escribe: false, titulo: "usuarios: select=* rechazado para la anon",
    async ejecutar(c, aplicada) {
      const r = await c.anon.from("usuarios").select("*").eq("id", c.D.ID.chofer1);
      if (aplicada) return permisoDenegado(r) ? pass("permission denied (42501)", errTxt(r)) : fail("permission denied (42501)", r.error ? errTxt(r) : "select=* devolvió datos");
      return !r.error ? pass("200 (C4 no aplicada)", "select=* permitido, como antes de C4") : fail("200 (C4 no aplicada)", errTxt(r));
    } },
  { id: "X-C2", grupo: "X", medida: "C2", escribe: true, titulo: "usuarios: UPDATE anónimo RECHAZADO (fila ficticia del chofer3)",
    async ejecutar(c) {
      const id = c.D.ID.chofer3, col = "zona_operativa";
      const foto = await c.svc.from("usuarios").select(`id,${col}`).eq("id", id);
      if (foto.error || !foto.data?.length) return skip(`no se pudo leer la fila ficticia del chofer3 (${errTxt(foto)})`);
      const original = foto.data[0][col];
      const r = await c.anon.from("usuarios").update({ [col]: c.marcador }).eq("id", id);
      const post = await c.svc.from("usuarios").select(`id,${col}`).eq("id", id);
      const cambio = post.data?.[0]?.[col] === c.marcador;
      if (cambio) {
        const rest = await seguro(() => c.svc.from("usuarios").update({ [col]: original }).eq("id", id).eq(col, c.marcador).select("id"));
        await c.incidente({ prueba: "X-C2", medida: "C2", detalle: "la anon pudo MODIFICAR usuarios.zona_operativa del chofer3 ficticio",
          deshecho: rest.error ? `ERROR al restaurar: ${errTxt(rest)}` : `${rest.data?.length ?? 0} fila restaurada al valor original`,
          pendiente_manual: rest.error ? `usuarios id=${id}: restaurar ${col} (o reaplicar el seed)` : null });
        return fail("rechazado y fila sin cambios", "LA FILA CAMBIÓ (incidente registrado)");
      }
      return permisoDenegado(r) || !r.error ? pass("rechazado y fila sin cambios", `${r.error ? errTxt(r) : "0 filas afectadas"}; la relectura confirma que no cambió`) : fail("rechazado y fila sin cambios", `sin cambios, pero con un error inesperado: ${errTxt(r)}`);
    } },
  { id: "X-C5A", grupo: "X", medida: "C5A", escribe: true, titulo: "usuarios: INSERT anónimo RECHAZADO",
    async ejecutar(c) {
      const id = crypto.randomUUID(), email = `regresion-${c.runId}${DOMINIO_STAGING}`;
      const r = await c.anon.from("usuarios").insert({ id, email, nombre: c.marcador, rol: "cliente" });
      const v = await c.svc.from("usuarios").select("id").eq("id", id);
      if ((v.data?.length ?? 0) > 0) {
        const del = await seguro(() => c.svc.from("usuarios").delete().eq("id", id).eq("email", email).select("id"));
        await c.incidente({ prueba: "X-C5A", medida: "C5A", detalle: "la anon pudo CREAR un usuario (rol cliente, ficticio)",
          deshecho: del.error ? `ERROR al borrar: ${errTxt(del)}` : `${del.data?.length ?? 0} usuario de prueba borrado (id + email de esta corrida)`,
          pendiente_manual: del.error ? `borrar usuarios id=${id} email=${email}` : null });
        return fail("rechazado (42501) y sin fila", "SE CREÓ el usuario (incidente registrado)");
      }
      return permisoDenegado(r) ? pass("rechazado (42501) y sin fila", `${errTxt(r)}; la relectura confirma que no existe`) : fail("rechazado (42501) y sin fila", `no se creó, pero el motivo no es un permiso: ${errTxt(r)}`);
    } },
  { id: "X-C5B", grupo: "X", medida: "C5B", escribe: true, titulo: "viaje_evidencias y paradas_viaje: INSERT anónimo RECHAZADO",
    async ejecutar(c) {
      const casos = [
        { tabla: "viaje_evidencias", fila: { carga_id: 101, evento: c.marcador, observacion: c.marcador, rol_usuario: "regresion" }, col: "evento" },
        { tabla: "paradas_viaje", fila: { carga_id: 101, orden: 99, tipo: "parada", direccion: c.marcador, estado: "pendiente" }, col: "direccion" },
      ];
      const det = [];
      for (const k of casos) {
        const r = await c.anon.from(k.tabla).insert(k.fila);
        const v = await c.svc.from(k.tabla).select("id").eq(k.col, c.marcador);
        if ((v.data?.length ?? 0) > 0) {
          const ids = v.data.map((x) => x.id);
          const del = await seguro(() => c.svc.from(k.tabla).delete().in("id", ids).eq(k.col, c.marcador).select("id"));
          await c.incidente({ prueba: "X-C5B", medida: "C5B", detalle: `la anon pudo INSERTAR en ${k.tabla} (fila ficticia con marcador)`,
            deshecho: del.error ? `ERROR al borrar: ${errTxt(del)}` : `${del.data?.length ?? 0} fila(s) de prueba borrada(s) (id + marcador de esta corrida)`,
            pendiente_manual: del.error ? `borrar ${k.tabla} id IN (${ids.join(", ")}) con ${k.col}='${c.marcador}'` : null });
          return fail("ambos rechazados (42501) y sin filas", `${k.tabla}: SE CREÓ la fila (incidente registrado)`);
        }
        if (!permisoDenegado(r)) det.push(`${k.tabla}: no se creó, pero el motivo no es un permiso (${errTxt(r)})`);
        else det.push(`${k.tabla}: rechazado`);
      }
      const ok = det.every((d) => d.endsWith("rechazado"));
      return ok ? pass("ambos rechazados (42501) y sin filas", det.join(" | ")) : fail("ambos rechazados (42501) y sin filas", det.join(" | "));
    } },
];

/**
 * Cambios ESPERADOS en V3 (v3-anon.mjs, que describe el estado PREVIO con las policies abiertas) según cada medida aplicada.
 * Cualquier otro resultado de V3 distinto de PASS después de la contención es una REGRESIÓN REAL.
 * (SKIP = la prueba depende de una fila que la medida ya no deja crear.)
 */
export const V3_CAMBIOS_ESPERADOS = Object.freeze({
  C2: { FAIL: ["B4"], SKIP: [] },                    // UPDATE anónimo de usuarios
  C3: { FAIL: ["A1", "A2", "A3"], SKIP: [] },        // esperan ver los 6 usuarios del seed, incluido el admin
  C4: { FAIL: ["A1", "A2", "A3"], SKIP: [] },        // leen email, rol, password, dni, cuit, alias…
  C5A: { FAIL: ["B1", "B3"], SKIP: ["B4", "B5"] },   // INSERT anónimo de usuarios (B4 y B5 dependen de B1)
  C5B: { FAIL: ["B8", "B10"], SKIP: ["B9", "B11"] }, // INSERT anónimo de paradas y evidencias
});
/** Para un conjunto de medidas aplicadas: qué pruebas de V3 pueden dejar de dar PASS sin que sea una regresión. */
export function v3Esperado(aplicadas) {
  const fail = new Set(), skipDep = new Set();
  for (const m of aplicadas) { for (const id of V3_CAMBIOS_ESPERADOS[m].FAIL) fail.add(id); for (const id of V3_CAMBIOS_ESPERADOS[m].SKIP) skipDep.add(id); }
  // Si la fila de la que depende no se pudo crear, V3 la saltea antes de ejecutarla: el SKIP gana sobre el FAIL
  // (p. ej. con C2 + C5A, B4 da SKIP porque B1 ya no crea el usuario).
  return { FAIL: [...fail].filter((id) => !skipDep.has(id)).sort(), SKIP: [...skipDep].sort() };
}

export function catalogo() {
  return [
    ...CONSULTAS.map((q) => (q.op === "update" ? pruebaEscrituraPermitida(q) : pruebaLectura(q))),
    ...PRUEBAS_X,
  ];
}

export function formatearListado(cat = catalogo()) {
  const l = ["Regresión anon · Fase 0 (modo --listar: NO se conecta a Supabase, NO lee claves, NO escribe nada)", ""];
  l.push("R) consultas reales del navegador: deben seguir funcionando con cualquier combinación de medidas", "");
  for (const p of cat.filter((x) => x.grupo === "R")) l.push(`${p.id.padEnd(6)} ${p.titulo}${p.escribe ? "  [ESCRIBE · solo con --escrituras · se restaura]" : ""}`);
  l.push("", "X) lo que cierra cada medida (cerrado si está en --aplicadas; abierto si no)", "");
  for (const p of cat.filter((x) => x.grupo === "X")) l.push(`${p.id.padEnd(6)} [${p.medida}] ${p.titulo}${p.escribe ? "  [ESCRIBE · solo con --escrituras y si la medida está aplicada · si se permite: INCIDENTE]" : ""}`);
  l.push("", `Total: ${cat.filter((x) => x.grupo === "R").length} pruebas R y ${cat.filter((x) => x.grupo === "X").length} pruebas X.`);
  l.push("", "V3 (v3-anon.mjs) después de la contención: SOLO estas pruebas pueden dejar de dar PASS; cualquier otra es una regresión real:");
  for (const [m, x] of Object.entries(V3_CAMBIOS_ESPERADOS)) l.push(`  ${m.padEnd(4)} FAIL ${x.FAIL.join(", ")}${x.SKIP.length ? ` · SKIP ${x.SKIP.join(", ")}` : ""}`);
  return l.join("\n");
}

// ── Incidentes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Crea el registrador de incidentes. `escribir(ruta, texto)` se inyecta en los tests. */
export function crearRegistroIncidentes({ dir, runId, host, escribir = (ruta, texto) => { mkdirSync(dir, { recursive: true }); writeFileSync(ruta, texto, "utf8"); }, log = salida }) {
  const lista = [];
  return {
    lista,
    async registrar(info) {
      const registro = { fecha: new Date().toISOString(), corrida: runId, proyecto: host, ...info };
      lista.push(registro);
      const ruta = join(dir, `incidente-${runId}-${info.prueba}.json`);
      let guardado = ruta;
      try { escribir(ruta, redactar(JSON.stringify(registro, null, 2))); } catch (e) { guardado = `NO se pudo guardar (${String(e?.message ?? e).slice(0, 80)})`; }
      log("");
      log("████ INCIDENTE: una escritura que la medida debía RECHAZAR fue PERMITIDA ████");
      log(`   prueba ${info.prueba} · medida ${info.medida}: ${info.detalle}`);
      log(`   deshecho: ${info.deshecho}`);
      if (info.pendiente_manual) log(`   ⚠ PENDIENTE MANUAL: ${info.pendiente_manual}`);
      log(`   constancia: ${guardado}`);
      log("   La corrida se detiene acá: no se ejecuta ninguna prueba más. NO aplicar esta medida en producción.");
      return registro;
    },
  };
}

// ── Barrido final de restos (independiente de la limpieza de cada prueba) ───────────────────────────────────────────────
/**
 * Busca con la service_role CUALQUIER fila que esta corrida pudo haber dejado (por su marcador único), aunque la limpieza
 * automática haya fallado o una prueba se haya cortado a mitad de camino. Solo lee. Devuelve la lista de restos con ids
 * exactos para borrarlos a mano en STAGING (o reaplicar el seed).
 */
export async function buscarRestos(svc, marcador, runId) {
  const consultas = [
    ["usuarios (nombre)", () => svc.from("usuarios").select("id").eq("nombre", marcador)],
    ["usuarios (email)", () => svc.from("usuarios").select("id").eq("email", `regresion-${runId}${DOMINIO_STAGING}`)],
    ["usuarios (zona_operativa)", () => svc.from("usuarios").select("id").eq("zona_operativa", marcador)],
    ["paradas_viaje (direccion)", () => svc.from("paradas_viaje").select("id").eq("direccion", marcador)],
    ["viaje_evidencias (evento)", () => svc.from("viaje_evidencias").select("id").eq("evento", marcador)],
  ];
  const restos = [];
  for (const [donde, q] of consultas) {
    let r;
    try { r = await q(); } catch (e) { r = { error: { message: String(e?.message ?? e) } }; }
    if (r.error) restos.push(`${donde}: NO se pudo verificar (${errTxt(r)}) — revisar a mano`);
    else if (r.data.length) restos.push(`${donde}: ${r.data.length} fila(s) con el marcador ${marcador} → ids ${r.data.map((x) => x.id).join(", ")}`);
  }
  return restos;
}

// ── Ejecución ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * c = { anon, svc, D, runId, aplicadas: string[], escrituras: boolean, incidentes: crearRegistroIncidentes(...) }.
 * Devuelve { resultados, incidentes, avisos, restos }. Se detiene ante el primer incidente, y también si una prueba que
 * ESCRIBE termina con una excepción (no se sabe si dejó algo a medias). Si hubo escrituras, al final barre los restos.
 */
export async function ejecutar(c, log = salida, cat = catalogo()) {
  const aplicadas = new Set(c.aplicadas);
  let detenido = null;
  const ctx = { ...c, marcador: `${PREFIJO_MARCADOR}-${c.runId}`, avisos: [],
    incidente: async (info) => { detenido = "corrida detenida por un incidente"; return c.incidentes.registrar(info); } };
  const resultados = [];
  let escribio = false;
  for (const p of cat) {
    let r;
    if (detenido) r = { estado: "NO EJECUTADA", esperado: "-", observado: detenido };
    else if (p.escribe && !c.escrituras) r = skip("escribe: requiere --escrituras y TILA_REGRESION_ESCRITURAS");
    else if (p.escribe && p.medida && !aplicadas.has(p.medida)) r = skip(`medida ${p.medida} no declarada como aplicada: no se intenta la escritura (no se modifican datos)`);
    else {
      if (p.escribe) escribio = true;
      try { r = await p.ejecutar(ctx, p.medida ? aplicadas.has(p.medida) : undefined); }
      catch (e) {
        r = fail("ejecución sin excepciones", `excepción: ${redactar(String(e?.message ?? e)).slice(0, 160)}`);
        if (p.escribe) {
          detenido = `corrida detenida: ${p.id} (escritura) terminó con una excepción`;
          ctx.avisos.push(`${p.id}: excepción en una prueba que escribe; se detuvo la corrida. Revisar el barrido de restos.`);
        }
      }
    }
    const fila = { id: p.id, grupo: p.grupo, medida: p.medida, titulo: p.titulo, ...r };
    resultados.push(fila);
    log(`${fila.estado.padEnd(4)} ${p.id.padEnd(6)} ${p.titulo}`);
    if (fila.estado !== "NO EJECUTADA") { log(`       esperado : ${fila.esperado}`); log(`       observado: ${fila.observado}`); }
  }
  const restos = escribio ? await buscarRestos(c.svc, ctx.marcador, c.runId) : [];
  for (const x of restos) log(`RESTO  ${x}`);
  return { resultados, incidentes: c.incidentes.lista, avisos: ctx.avisos, restos };
}

export function resumir({ resultados, incidentes, avisos = [], restos = [] }) {
  const cuenta = (g, e) => resultados.filter((r) => r.grupo === g && r.estado === e).length;
  const fails = resultados.filter((r) => r.estado === "FAIL");
  // Un aviso (p. ej. una restauración fallida) o un resto en staging nunca puede terminar en "OK".
  const codigo = incidentes.length ? 4 : (fails.length || avisos.length || restos.length) ? 1 : 0;
  return {
    codigo, fails,
    lineas: ["R", "X"].map((g) => `  ${g}: PASS ${cuenta(g, "PASS")} · FAIL ${cuenta(g, "FAIL")} · SKIP ${cuenta(g, "SKIP")}${cuenta(g, "NO EJECUTADA") ? ` · NO EJECUTADAS ${cuenta(g, "NO EJECUTADA")}` : ""}`),
  };
}

// ── main ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function main(argv, env) {
  const a = parsearArgs(argv);
  if (a.errores.length) { for (const e of a.errores) salida("ERROR:", e); return 2; }
  if (a.ayuda) {
    salida("Uso: node --env-file=.env.staging scripts/staging/smoke/regresion-anon.mjs --aplicadas=ninguna|C2,C3,C4,C5A,C5B [--escrituras] | --listar");
    salida("  --aplicadas  medidas YA aplicadas en staging (obligatorio)        --escrituras  habilita las pruebas que escriben (exige TILA_REGRESION_ESCRITURAS=<ref>)");
    salida("  --listar     muestra las pruebas sin conectarse a nada");
    return 0;
  }
  if (a.listar) { salida(formatearListado()); return 0; }

  const v = validarConfigRegresion(env, a);
  if (!v.ok) { salida("CONFIGURACIÓN INVÁLIDA — no se abrió ninguna conexión:"); for (const e of v.errores) salida("  ✗", e); return 2; }
  const { cfg } = v;
  definirSecretos([cfg.anon, cfg.service]);
  const runId = crypto.randomBytes(3).toString("hex");
  const host = new URL(cfg.url).hostname;
  salida(`entorno: staging · proyecto: ${host} · corrida: ${runId} · aplicadas: ${a.aplicadas.join(",") || "ninguna"} · escrituras: ${v.escriturasHabilitadas ? "HABILITADAS" : "no"}`);

  const { createClient } = await import("@supabase/supabase-js");
  const D = await import("../seed/datos.mjs");
  const conTimeout = (u, o) => fetch(u, { ...o, signal: AbortSignal.timeout(25000) });
  const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: conTimeout } };
  const anon = createClient(cfg.url, cfg.anon, opts), svc = createClient(cfg.url, cfg.service, opts);

  const huella = await verificarHuellaStaging(svc, D);
  if (!huella.ok) { salida("HUELLA DE STAGING NO VERIFICADA — no se ejecutó ninguna prueba:"); for (const m of huella.motivos) salida("  ✗", m); return 2; }
  salida("Huella de staging: OK (sin tabla backup_*, todos los usuarios ficticios, admin del seed presente).");

  const dir = resolve(env.TILA_REGRESION_INCIDENTES_DIR || join(os.tmpdir(), "tila-regresion-anon"));
  const incidentes = crearRegistroIncidentes({ dir, runId, host });
  salida("");
  const res = await ejecutar({ anon, svc, D, runId, aplicadas: a.aplicadas, escrituras: v.escriturasHabilitadas, incidentes });
  const s = resumir(res);
  salida("", "RESUMEN");
  for (const l of s.lineas) salida(l);
  for (const r of s.fails) salida(`  ✗ FAIL ${r.id}: ${r.observado}`);
  for (const w of res.avisos) salida(`  ⚠ ${w}`);
  for (const x of res.restos) salida(`  ⚠ RESTO EN STAGING (borrar a mano o reaplicar el seed): ${x}`);
  salida("", s.codigo === 0 ? "REGRESIÓN OK." : s.codigo === 4 ? "INCIDENTE: corrida detenida. Ver la constancia arriba." : "HAY FAIL: no avanzar con la medida; aplicar su rollback en staging y revisar.");
  return s.codigo;
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase().endsWith("regresion-anon.mjs")) {
  main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; }, (e) => { salida("ERROR inesperado:", e?.message ?? e); process.exitCode = 2; });
}
