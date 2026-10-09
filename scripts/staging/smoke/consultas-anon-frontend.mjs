// Inventario de TODAS las consultas que el NAVEGADOR hace directo a Supabase con la clave anon
// (cliente de app/lib/supabase.ts). Fase 0 de seguridad, contención C2–C5 (docs/seguridad/03-FASE0-CONTENCION.md).
//
// Es la FUENTE ÚNICA que usan:
//   · scripts/staging/smoke/regresion-anon.mjs  → repite cada consulta contra STAGING (deben seguir funcionando).
//   · supabase/tests/fase0Contencion.test.mjs   → recorre app/ y falla si aparece una consulta anon que no está acá,
//                                                  o si algo lee de `usuarios` una columna fuera de COLUMNAS_USUARIOS_ANON.
//
// Este archivo NO se conecta a nada: son solo datos.
// `origen` es informativo (archivo:línea al 2026-10-09); la coincidencia con el código se hace por archivo + tabla +
// operación + columnas + filtros, no por número de línea.

/** Las 12 columnas de public.usuarios que el navegador lee con la anon (C4 deja SELECT solo sobre estas). */
export const COLUMNAS_USUARIOS_ANON = Object.freeze([
  "id", "nombre", "telefono", "vehiculo", "tipo_vehiculo", "vehiculo_activo_id",
  "bateria_nivel", "bateria_cargando", "ultima_senal_at", "online", "navegador_preferido", "categoria_legal",
]);

/** Todas las columnas de public.usuarios en producción (foto del 2026-09-19, docs/staging/sql/01-schema.sql). */
export const COLUMNAS_USUARIOS_TODAS = Object.freeze([
  "id", "nombre", "email", "password", "telefono", "rol", "acepta_terminos", "created_at", "cuit", "contacto", "direccion",
  "deposito", "dni", "cuit_cuil", "licencia", "cnrt_ruta", "antecedentes", "patente", "vehiculo", "capacidad_carga",
  "seguro_vehiculo", "seguro_carga", "vtv_rto", "metodo_cobro", "alias_cbu_cvu", "titular_cuenta", "banco_billetera",
  "estado_validacion", "online", "zona_operativa", "estado_aprobacion", "eliminado", "bateria_nivel", "bateria_cargando",
  "ultima_senal_at", "categoria_legal", "tipo_vehiculo", "tipo_carroceria", "navegador_preferido", "vehiculo_activo_id",
  "fecha_aceptacion_terminos", "estado_doc",
]);

/** Columnas de usuarios que, tras C4, la anon NO puede leer. */
export const COLUMNAS_USUARIOS_CERRADAS = Object.freeze(COLUMNAS_USUARIOS_TODAS.filter((c) => !COLUMNAS_USUARIOS_ANON.includes(c)));

/** Archivos del navegador que importan el cliente anon y consultan tablas (los demás usan la API del servidor). */
export const ARCHIVOS_CLIENTE_ANON = Object.freeze([
  "app/admin/page.tsx",
  "app/components/GestionVehiculosChofer.tsx",
  "app/components/SubirDocumentacion.tsx",
  "app/components/historial-chofer.tsx",
  "app/components/historial-cliente.tsx",
  "app/panel-chofer/page.tsx",
  "app/panel-cliente/page.tsx",
  "app/viaje-activo/page.tsx",
]);

// Valores de prueba: salen SIEMPRE del seed ficticio de staging (scripts/staging/seed/datos.mjs → D).
const choferes12 = (D) => [D.ID.chofer1, D.ID.chofer2];
const clientes12 = (D) => [D.ID.cliente1, D.ID.cliente2];
const docsDe = (D, k) => D.documentacion("x").filas.filter((f) => f.chofer_id === D.ID[k]).length;

/**
 * Cada consulta: id · origen · archivo · tabla · op ("select" | "update") · columnas (tal cual el código, sin espacios)
 * · filtros [{ t: "eq" | "in", col, valor(D) }] · orden (columna) · single · minFilas(D) · escribe.
 * Para "update": `cambios` son las columnas que el código escribe; la prueba restaura la fila después.
 */
export const CONSULTAS = Object.freeze([
  // ── usuarios (C3 y C4 la afectan) ────────────────────────────────────────────────────────────────────────────────────
  { id: "R01", origen: "app/admin/page.tsx:1330", archivo: "app/admin/page.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,bateria_nivel,bateria_cargando,ultima_senal_at", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R02", origen: "app/components/GestionVehiculosChofer.tsx:49", archivo: "app/components/GestionVehiculosChofer.tsx", tabla: "usuarios", op: "select",
    columnas: "vehiculo_activo_id", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R03", origen: "app/components/historial-chofer.tsx:68", archivo: "app/components/historial-chofer.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,telefono", filtros: [{ t: "in", col: "id", valor: clientes12 }], minFilas: () => 2 },
  { id: "R04", origen: "app/components/historial-cliente.tsx:91", archivo: "app/components/historial-cliente.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,vehiculo,tipo_vehiculo", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R05", origen: "app/panel-chofer/page.tsx:272", archivo: "app/panel-chofer/page.tsx", tabla: "usuarios", op: "select",
    columnas: "vehiculo_activo_id,categoria_legal", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R06", origen: "app/panel-chofer/page.tsx:334", archivo: "app/panel-chofer/page.tsx", tabla: "usuarios", op: "select",
    columnas: "online,navegador_preferido,vehiculo_activo_id", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R07", origen: "app/panel-cliente/page.tsx:574", archivo: "app/panel-cliente/page.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,vehiculo,telefono,bateria_nivel,bateria_cargando,ultima_senal_at,online,vehiculo_activo_id", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R08", origen: "app/viaje-activo/page.tsx:808", archivo: "app/viaje-activo/page.tsx", tabla: "usuarios", op: "select",
    columnas: "navegador_preferido", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },

  // ── documentacion_chofer (C2–C5 no la tocan: debe seguir igual) ──────────────────────────────────────────────────────
  { id: "R09", origen: "app/admin/page.tsx:375", archivo: "app/admin/page.tsx", tabla: "documentacion_chofer", op: "select",
    columnas: "tipo,url", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], minFilas: (D) => docsDe(D, "chofer1") },
  { id: "R10", origen: "app/admin/page.tsx:1548", archivo: "app/admin/page.tsx", tabla: "documentacion_chofer", op: "select",
    columnas: "tipo", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], minFilas: (D) => docsDe(D, "chofer1") },
  { id: "R11", origen: "app/components/GestionVehiculosChofer.tsx:50", archivo: "app/components/GestionVehiculosChofer.tsx", tabla: "documentacion_chofer", op: "select",
    columnas: "tipo,url", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], minFilas: (D) => docsDe(D, "chofer1") },
  { id: "R12", origen: "app/components/SubirDocumentacion.tsx:58", archivo: "app/components/SubirDocumentacion.tsx", tabla: "documentacion_chofer", op: "select",
    columnas: "tipo,url", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], minFilas: (D) => docsDe(D, "chofer1") },
  { id: "R13", origen: "app/panel-chofer/page.tsx:273 · :338 · :759 (misma consulta)", archivo: "app/panel-chofer/page.tsx", tabla: "documentacion_chofer", op: "select",
    columnas: "tipo,url", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], minFilas: (D) => docsDe(D, "chofer1") },

  // ── vehiculos ────────────────────────────────────────────────────────────────────────────────────────────────────────
  { id: "R14", origen: "app/components/GestionVehiculosChofer.tsx:48", archivo: "app/components/GestionVehiculosChofer.tsx", tabla: "vehiculos", op: "select",
    columnas: "*", filtros: [{ t: "eq", col: "chofer_id", valor: (D) => D.ID.chofer1 }], orden: "created_at", minFilas: () => 1 },
  { id: "R15", origen: "app/panel-chofer/page.tsx:289", archivo: "app/panel-chofer/page.tsx", tabla: "vehiculos", op: "select",
    columnas: "*", filtros: [{ t: "eq", col: "id", valor: (D) => D.VEHICULO_ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R16", origen: "app/panel-cliente/page.tsx:584", archivo: "app/panel-cliente/page.tsx", tabla: "vehiculos", op: "select",
    columnas: "id,marca,modelo,patente,tipo_vehiculo,anio", filtros: [{ t: "in", col: "id", valor: (D) => [D.VEHICULO_ID.chofer1, D.VEHICULO_ID.chofer2] }], minFilas: () => 2 },

  // ── paradas_viaje (C5B quita solo el INSERT; SELECT y UPDATE siguen) ──────────────────────────────────────────────────
  { id: "R17", origen: "app/admin/page.tsx:1309", archivo: "app/admin/page.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "in", col: "carga_id", valor: () => [101, 103] }], orden: "orden", minFilas: () => 5 },
  { id: "R18", origen: "app/components/historial-chofer.tsx:54", archivo: "app/components/historial-chofer.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "in", col: "carga_id", valor: () => [103] }], orden: "orden", minFilas: () => 2 },
  { id: "R19", origen: "app/components/historial-cliente.tsx:77", archivo: "app/components/historial-cliente.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "in", col: "carga_id", valor: () => [101, 103] }], orden: "orden", minFilas: () => 5 },
  { id: "R20", origen: "app/panel-chofer/page.tsx:483", archivo: "app/panel-chofer/page.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "in", col: "carga_id", valor: () => [103] }], orden: "orden", minFilas: () => 2 },
  { id: "R21", origen: "app/panel-cliente/page.tsx:564", archivo: "app/panel-cliente/page.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "in", col: "carga_id", valor: () => [101, 103] }], orden: "orden", minFilas: () => 5 },
  { id: "R22", origen: "app/viaje-activo/page.tsx:505 · :799 (misma consulta)", archivo: "app/viaje-activo/page.tsx", tabla: "paradas_viaje", op: "select",
    columnas: "*", filtros: [{ t: "eq", col: "carga_id", valor: () => 103 }], orden: "orden", minFilas: () => 2 },

  // ── viaje_evidencias (C5B quita solo el INSERT; SELECT sigue) ──────────────────────────────────────────────────────────
  { id: "R23", origen: "app/admin/page.tsx:546 · :871 (misma consulta)", archivo: "app/admin/page.tsx", tabla: "viaje_evidencias", op: "select",
    columnas: "*", filtros: [{ t: "eq", col: "carga_id", valor: () => 103 }], orden: "created_at", minFilas: () => 3 },

  // ── ÚNICA escritura anon que el navegador sigue haciendo (no la toca ninguna medida C2–C5) ─────────────────────────────
  { id: "R24", origen: "app/viaje-activo/page.tsx:819", archivo: "app/viaje-activo/page.tsx", tabla: "paradas_viaje", op: "update",
    cambios: ["estado", "completada_at"], filtros: [{ t: "eq", col: "id", valor: () => 5 }], minFilas: () => 1, escribe: true },
]);
