// Arma los lotes SQL de PRODUCCIÓN (y el lote legal de staging) concatenando las migraciones TAL CUAL están en
// supabase/migrations, cada una con su BEGIN/COMMIT y sus guardas. Solo escribe archivos en docs/seguridad/lotes/:
// no se conecta a ninguna base. Los lotes los pega el usuario en el SQL Editor, con autorización expresa.
//
//   node scripts/produccion/armar-lotes.mjs
//
// Orden y dependencias (docs/seguridad/07-PLAN-DESPLIEGUE-SEGURIDAD.md §2 y docs/google-play/PUBLICACION-GOOGLE-PLAY.md §6):
//   P1 ADITIVO  (ANTES del código nuevo): S5 → E1 → E2 → M1 → L1. Solo agrega tablas/funciones/filas; el código actual de
//               producción sigue funcionando igual (L1: el alta busca la fila por versión, no por estado).
//   P2 FASE 0   (DESPUÉS del código nuevo): C3 → C4 → C5A → C5B.
//   P3 CIERRE   (DESPUÉS de P2): S1 → S2 → S3 → S4 → S6 → S7. Luego R1 en el panel de Supabase.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const RAIZ = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
export const MIGRACIONES = {
  S5: "20261011_auditoria_operaciones.sql",
  C3: "20261009_ocultar_admins_lectura_anon.sql",
  C4: "20261009_usuarios_columnas_lectura_anon.sql",
  C5A: "20261009_quitar_insert_anon_usuarios.sql",
  C5B: "20261009_quitar_insert_anon_evidencias_paradas.sql",
  S1: "20261010_cerrar_lectura_anon_vehiculos.sql",
  S2: "20261010_cerrar_lectura_anon_documentacion_chofer.sql",
  S3: "20261010_buckets_privados_choferes_vehiculos.sql",
  S4: "20261011_cerrar_acceso_anon_viaje_evidencias.sql",
  S6: "20261012_cerrar_acceso_anon_paradas_viaje.sql",
  S7: "20261012_quitar_tablas_realtime_publico.sql",
  E1: "20261203_eliminacion_cuentas_modelo.sql",
  E2: "20261203_eliminacion_cuentas_funciones.sql",
  M1: "20261204_moderacion_chat.sql",
  L1: "20261205_documentos_legales_v2026_12.sql",
};

const ES_PRODUCCION = "EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname LIKE 'backup\\_%\\_20260614')";

const GUARDA_PRODUCCION = `-- Guarda de identidad: solo corre en PRODUCCIÓN (la única base con las tablas backup_*_20260614). En otra base aborta sin tocar nada.
DO $identidad$ BEGIN
  IF NOT ${ES_PRODUCCION} THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base NO es producción (no existen las tablas backup_*_20260614). No se modificó nada.';
  END IF;
END $identidad$;`;

const GUARDA_STAGING = `-- Guarda de identidad: si existen las tablas backup_*_20260614 (solo producción), aborta antes de tocar nada.
DO $identidad$ BEGIN
  IF ${ES_PRODUCCION} THEN
    RAISE EXCEPTION 'LOTE ABORTADO: esta base parece PRODUCCIÓN (existen tablas backup_*). No se modificó nada.';
  END IF;
END $identidad$;`;

export const LOTES = [
  { archivo: "LOTE-PRODUCCION-1-ADITIVO.sql", nombre: "LOTE PRODUCCION 1", entorno: "produccion", ids: ["S5", "E1", "E2", "M1", "L1"],
    cuando: "ANTES de desplegar el código nuevo (respaldo hecho y autorización expresa)." },
  { archivo: "LOTE-PRODUCCION-2-FASE0.sql", nombre: "LOTE PRODUCCION 2", entorno: "produccion", ids: ["C3", "C4", "C5A", "C5B"],
    cuando: "DESPUÉS de desplegar el código nuevo en Vercel y comprobar la recorrida rápida." },
  { archivo: "LOTE-PRODUCCION-3-CIERRE.sql", nombre: "LOTE PRODUCCION 3", entorno: "produccion", ids: ["S1", "S2", "S3", "S4", "S6", "S7"],
    cuando: "DESPUÉS del lote 2 y de su verificación. Luego R1 en el panel (Realtime público desactivado)." },
  { archivo: "LOTE-STAGING-2-LEGAL.sql", nombre: "LOTE STAGING 2", entorno: "staging", ids: ["L1"],
    cuando: "En STAGING, para probar el alta con los documentos v2026-12 antes de producción." },
];

export function armarLote(lote, leer) {
  const proyecto = lote.entorno === "produccion" ? "imbtepvdscdtpxkleihi" : "givvbdfieqobcpjuecgt";
  const partes = [
    `-- ${lote.nombre} · SOLO en el SQL Editor de ${lote.entorno === "produccion" ? "PRODUCCIÓN" : "STAGING"} (URL con ${proyecto}).`,
    `-- Cuándo: ${lote.cuando}`,
    `-- Orden: ${lote.ids.join(" → ")}. Cada migración es su propia transacción (BEGIN/COMMIT) con guardas: si una falla, el editor`,
    `-- se detiene ahí, esa no deja cambios y las anteriores quedan aplicadas. Copiar el error completo y avisar. No reintentar a ciegas.`,
    `-- Generado por scripts/produccion/armar-lotes.mjs a partir de supabase/migrations (no editar a mano).`,
    lote.entorno === "produccion" ? GUARDA_PRODUCCION : GUARDA_STAGING,
  ];
  for (const id of lote.ids) {
    const archivo = MIGRACIONES[id];
    partes.push(`\n-- ═══════════════════ ${id} · ${archivo} ═══════════════════`);
    partes.push(leer(archivo).trim());
  }
  partes.push(`\n-- FIN DEL ${lote.nombre}: si llegaste acá sin errores, se aplicaron ${lote.ids.length} migraciones.`);
  partes.push(`SELECT '${lote.nombre} OK: ${lote.ids.join(" ")} aplicadas' AS resultado;\n`);
  return partes.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const leer = (archivo) => {
    const ruta = path.join(RAIZ, "supabase/migrations", archivo);
    if (!existsSync(ruta)) throw new Error(`falta ${archivo}: si es L1, generarla con scripts/legal/generar-migracion-version.mjs`);
    return readFileSync(ruta, "utf8").replace(/\r\n/g, "\n");
  };
  const destino = path.join(RAIZ, "docs/seguridad/lotes");
  mkdirSync(destino, { recursive: true });
  for (const lote of LOTES) {
    const sql = armarLote(lote, leer);
    writeFileSync(path.join(destino, lote.archivo), sql);
    console.log(`${lote.archivo}: ${sql.split("\n").length} líneas (${lote.ids.join(" ")})`);
  }
}
