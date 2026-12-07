// Genera la migración que publica una versión nueva de los documentos legales (L1) con el hash EXACTO que calcula
// app/lib/legal/hash.ts sobre el contenido local. Se niega si el texto todavía tiene marcadores «…» o datos pendientes.
//
//   node scripts/legal/generar-migracion-version.mjs 2026-12 [--salida supabase/migrations/20261205_documentos_legales_v2026_12.sql]
//
// La migración inserta las tres filas en 'borrador' y, en la MISMA transacción, pasa la vigente anterior a 'reemplazado'
// y la nueva a 'vigente' (procedimiento de 20260725_documentos_legales_y_consentimientos.sql). Es idempotente y aborta
// si ya existe la versión con otro hash.
import { writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const RAIZ = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const TIPOS = [
  ["terminos", "terminos"],
  ["privacidad", "privacidad"],
  ["contrato_transportista", "contrato-transportista"],
];

export function verificarTextoPublicable(doc) {
  const problemas = [];
  const texto = `${doc.titulo}\n${doc.contenido}`;
  if (/[«»]/.test(texto)) problemas.push("tiene marcadores «…» sin completar");
  if (/pendiente de (constitución|asignación|definición)/i.test(texto)) problemas.push("conserva datos societarios pendientes");
  return problemas;
}

export async function cargarVersion(version) {
  const { hashDocumentoLegal } = await import(pathToFileURL(path.join(RAIZ, "app/lib/legal/hash.ts")).href);
  const docs = [];
  for (const [tipo, carpeta] of TIPOS) {
    const ruta = `app/lib/legal/${carpeta}/v${version}.ts`;
    const { documento } = await import(pathToFileURL(path.join(RAIZ, ruta)).href);
    if (documento.tipoDocumento !== tipo || documento.version !== version) {
      throw new Error(`${ruta}: tipoDocumento/version no coinciden (${documento.tipoDocumento} ${documento.version})`);
    }
    docs.push({ tipo, ruta, documento, hash: hashDocumentoLegal(documento) });
  }
  return docs;
}

export function armarSql(version, docs) {
  const filas = docs.map((d) => `    ('${d.tipo}', '${d.hash}', '${d.ruta}')`).join(",\n");
  return `-- L1 · Publica la versión ${version} de Términos, Privacidad y Contrato de transportistas. ADITIVA.
-- Generado por scripts/legal/generar-migracion-version.mjs (hash = app/lib/legal/hash.ts sobre el contenido local).
-- Si el texto de algún .ts cambia, hay que volver a generar este archivo.
--
-- Qué hace, en UNA transacción: inserta las 3 filas nuevas en 'borrador'; pasa la vigente anterior de cada tipo a
-- 'reemplazado' y la nueva a 'vigente'. No borra ni modifica contenido de ninguna fila publicada.
-- Compatibilidad: el registro busca la fila por (tipo, versión), no por estado. Por eso el código anterior, que acepta la
-- versión vieja, sigue funcionando después de esta migración, y se puede aplicar ANTES de desplegar el código nuevo.
-- Rollback: no hay vuelta atrás de estado (el trigger no permite reemplazado → vigente) y no hace falta: si se vuelve al
-- código anterior, las altas siguen registrando la versión anterior, cuya fila sigue existiendo con su hash.
-- Idempotente: si la versión ya está vigente con el mismo hash, no cambia nada. Si existe con otro hash, aborta.

BEGIN;

CREATE TEMP TABLE _l1_nuevos (tipo text PRIMARY KEY, hash text NOT NULL, ruta text NOT NULL) ON COMMIT DROP;
INSERT INTO _l1_nuevos (tipo, hash, ruta) VALUES
${filas};

DO $guarda$
DECLARE r record;
BEGIN
  FOR r IN SELECT n.tipo, n.hash, d.hash_documento FROM _l1_nuevos n
             JOIN public.documentos_legales d ON d.tipo_documento = n.tipo AND d.version = '${version}' LOOP
    IF r.hash_documento <> r.hash THEN
      RAISE EXCEPTION 'L1 ABORTADO: % v${version} ya existe con otro hash (%). No se modificó nada.', r.tipo, r.hash_documento;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.tipos_documento_legal WHERE codigo IN (SELECT tipo FROM _l1_nuevos)) <> 3 THEN
    RAISE EXCEPTION 'L1 ABORTADO: faltan tipos en tipos_documento_legal. No se modificó nada.';
  END IF;
END
$guarda$;

INSERT INTO public.documentos_legales (tipo_documento, version, hash_documento, ruta_documento, estado)
SELECT tipo, '${version}', hash, ruta, 'borrador' FROM _l1_nuevos
ON CONFLICT (tipo_documento, version) DO NOTHING;

UPDATE public.documentos_legales d SET estado = 'reemplazado'
 WHERE d.estado = 'vigente' AND d.version <> '${version}' AND d.tipo_documento IN (SELECT tipo FROM _l1_nuevos);

UPDATE public.documentos_legales d SET estado = 'vigente'
 WHERE d.version = '${version}' AND d.estado = 'borrador' AND d.tipo_documento IN (SELECT tipo FROM _l1_nuevos);

DO $verificacion$
BEGIN
  IF (SELECT count(*) FROM public.documentos_legales d JOIN _l1_nuevos n
        ON n.tipo = d.tipo_documento AND d.version = '${version}' AND d.hash_documento = n.hash AND d.estado = 'vigente') <> 3 THEN
    RAISE EXCEPTION 'L1 REVERTIDO: las 3 filas v${version} no quedaron vigentes con el hash esperado.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.documentos_legales WHERE estado = 'vigente'
              AND tipo_documento IN (SELECT tipo FROM _l1_nuevos) AND version <> '${version}') THEN
    RAISE EXCEPTION 'L1 REVERTIDO: quedó vigente una versión anterior.';
  END IF;
  RAISE NOTICE 'L1 OK: documentos legales v${version} vigentes.';
END
$verificacion$;

COMMIT;
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  if (!/^\d{4}-\d{2}$/.test(version ?? "")) throw new Error("uso: generar-migracion-version.mjs AAAA-MM [--salida ruta]");
  const iSalida = process.argv.indexOf("--salida");
  const salida = iSalida > 0 ? process.argv[iSalida + 1] : null;
  const docs = await cargarVersion(version);
  const problemas = docs.flatMap((d) => verificarTextoPublicable(d.documento).map((p) => `${d.ruta}: ${p}`));
  if (problemas.length) {
    console.error("No se genera la migración:\n  " + problemas.join("\n  "));
    process.exit(1);
  }
  const sql = armarSql(version, docs);
  if (salida) {
    writeFileSync(path.resolve(RAIZ, salida), sql);
    console.log(`Escrito ${salida}`);
  } else {
    process.stdout.write(sql);
  }
  for (const d of docs) console.log(`${d.tipo} v${version} ${d.hash}`);
}
