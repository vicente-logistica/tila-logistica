/**
 * Estados de un viaje en curso (entre la aceptación y la finalización), según la máquina de estados real de
 * app/api/cargas/estado/route.ts. Coinciden con ESTADOS_ACTIVOS de app/api/cargas/activa/route.ts y de
 * app/panel-chofer/page.tsx, y con los índices de la migración 20261009_modulo_empresas_modelo.sql
 * (lo comprueban los tests).
 */
export const ESTADOS_VIAJE_ACTIVOS = ["Chofer asignado", "En camino", "Carga retirada", "En ruta", "Descarga completada"] as const;
