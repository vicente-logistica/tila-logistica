/**
 * Interruptor del módulo de empresas: variable de entorno del SERVIDOR `TILA_MODULO_EMPRESAS`.
 *   off (o sin definir) → el módulo no existe: las rutas nuevas responden 404 y /api/cargas/publicar no consulta
 *                         ninguna tabla nueva. Es el valor por defecto, y el obligatorio mientras la migración de la
 *                         fase 1 no esté aplicada en esa base.
 *   dadora              → registro y gestión de empresas dadoras de cargas (fase 3).
 *   completo            → además, empresas transportistas (fases 4 en adelante).
 * Cualquier otro valor se trata como `off` (falla cerrada).
 */
export type ModoModuloEmpresas = "off" | "dadora" | "completo";

export function modoModuloEmpresas(env: Record<string, string | undefined> = process.env): ModoModuloEmpresas {
  const v = (env.TILA_MODULO_EMPRESAS ?? "").trim().toLowerCase();
  return v === "dadora" || v === "completo" ? v : "off";
}

export function dadoraHabilitada(env: Record<string, string | undefined> = process.env): boolean {
  return modoModuloEmpresas(env) !== "off";
}

export function transportistaHabilitada(env: Record<string, string | undefined> = process.env): boolean {
  return modoModuloEmpresas(env) === "completo";
}
