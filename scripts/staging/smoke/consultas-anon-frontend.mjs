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
  "app/components/GestionVehiculosChofer.tsx",
  "app/panel-chofer/page.tsx",
  "app/viaje-activo/page.tsx",
]);

/**
 * Cierre de datos personales (2026-12-07, migración 20261207_usuarios_cerrar_datos_personales_anon.sql): R01, R03, R04 y R07
 * pasaron a GET /api/usuarios/contrapartes (sesión firmada, solo partes del viaje o admin) y la anon deja de leer estas columnas.
 * Las consultas quedan abajo marcadas `retirada` (historia de C4 y su regresión de staging); el inventario vigente las excluye.
 */
export const COLUMNAS_USUARIOS_PERSONALES_CERRADAS = Object.freeze(["nombre", "telefono", "bateria_nivel", "bateria_cargando", "ultima_senal_at"]);
/** Columnas de usuarios que la anon sigue leyendo después del cierre (las que usan R02, R05, R06 y R08). */
export const COLUMNAS_USUARIOS_ANON_VIGENTES = Object.freeze(COLUMNAS_USUARIOS_ANON.filter((c) => !COLUMNAS_USUARIOS_PERSONALES_CERRADAS.includes(c)));

// Valores de prueba: salen SIEMPRE del seed ficticio de staging (scripts/staging/seed/datos.mjs → D).
const choferes12 = (D) => [D.ID.chofer1, D.ID.chofer2];
const clientes12 = (D) => [D.ID.cliente1, D.ID.cliente2];

/**
 * Cada consulta: id · origen · archivo · tabla · op ("select" | "update") · columnas (tal cual el código, sin espacios)
 * · filtros [{ t: "eq" | "in", col, valor(D) }] · orden (columna) · single · minFilas(D) · escribe.
 * Para "update": `cambios` son las columnas que el código escribe; la prueba restaura la fila después.
 */
export const CONSULTAS = Object.freeze([
  // ── usuarios (C3 y C4 la afectan) ────────────────────────────────────────────────────────────────────────────────────
  { id: "R01", retirada: "2026-12-07", origen: "app/admin/page.tsx:1330", archivo: "app/admin/page.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,bateria_nivel,bateria_cargando,ultima_senal_at", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R02", origen: "app/components/GestionVehiculosChofer.tsx:49", archivo: "app/components/GestionVehiculosChofer.tsx", tabla: "usuarios", op: "select",
    columnas: "vehiculo_activo_id", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R03", retirada: "2026-12-07", origen: "app/components/historial-chofer.tsx:68", archivo: "app/components/historial-chofer.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,telefono", filtros: [{ t: "in", col: "id", valor: clientes12 }], minFilas: () => 2 },
  { id: "R04", retirada: "2026-12-07", origen: "app/components/historial-cliente.tsx:91", archivo: "app/components/historial-cliente.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,vehiculo,tipo_vehiculo", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R05", origen: "app/panel-chofer/page.tsx:272", archivo: "app/panel-chofer/page.tsx", tabla: "usuarios", op: "select",
    columnas: "vehiculo_activo_id,categoria_legal", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R06", origen: "app/panel-chofer/page.tsx:334", archivo: "app/panel-chofer/page.tsx", tabla: "usuarios", op: "select",
    columnas: "online,navegador_preferido,vehiculo_activo_id", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },
  { id: "R07", retirada: "2026-12-07", origen: "app/panel-cliente/page.tsx:574", archivo: "app/panel-cliente/page.tsx", tabla: "usuarios", op: "select",
    columnas: "id,nombre,vehiculo,telefono,bateria_nivel,bateria_cargando,ultima_senal_at,online,vehiculo_activo_id", filtros: [{ t: "in", col: "id", valor: choferes12 }], minFilas: () => 2 },
  { id: "R08", origen: "app/viaje-activo/page.tsx:808", archivo: "app/viaje-activo/page.tsx", tabla: "usuarios", op: "select",
    columnas: "navegador_preferido", filtros: [{ t: "eq", col: "id", valor: (D) => D.ID.chofer1 }], single: true, minFilas: () => 1 },

  // R09–R24 (documentacion_chofer, vehiculos, paradas_viaje, viaje_evidencias) se quitaron al integrar con
  // feat/empresas-fase1: esas lecturas y la escritura de paradas pasaron a la API del servidor (sesión firmada),
  // y S1, S2, S4 y S6 les quitan todo acceso a la anon (docs/seguridad/07-PLAN-DESPLIEGUE-SEGURIDAD.md).
]);

/** Consultas que el navegador TODAVÍA hace con la anon (sin las retiradas). */
export const CONSULTAS_VIGENTES = Object.freeze(CONSULTAS.filter((q) => !q.retirada));
