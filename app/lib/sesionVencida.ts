/**
 * Aviso de SESIÓN VENCIDA en el navegador. Las lecturas privadas (vehículos, documentación, evidencias) solo se hacen con la
 * sesión firmada: si el servidor responde 401/403 o la cookie es de otra cuenta, no hay datos ni alternativa anónima; se
 * avisa una vez y <AvisoSesionVencida /> ofrece volver a iniciar sesión.
 */
export const EVENTO_SESION_VENCIDA = "tila:sesion-vencida";

export function avisarSesionVencida(): void {
  try { window.dispatchEvent(new Event(EVENTO_SESION_VENCIDA)); } catch { /* fuera del navegador */ }
}

/** Respuesta de una lectura privada: datos, sesión vencida (401/403 o cookie ajena) o error del servidor/red. */
export type LecturaPrivada<T> = { ok: true; datos: T } | { ok: false; motivo: "sesion" | "error" };

/**
 * GET a una ruta con sesión estricta. `usuarioEsperado`: la cuenta del panel; si la respuesta trae otro `usuario_id`, la
 * cookie es de OTRA cuenta → se trata como sesión vencida (nunca se muestran datos ajenos).
 */
export async function leerPrivado(url: string, usuarioEsperado?: string): Promise<LecturaPrivada<Record<string, unknown>>> {
  let status = 0;
  let datos: Record<string, unknown> | null = null;
  try {
    const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
    status = res.status;
    datos = await res.json().catch(() => null);
  } catch {
    return { ok: false, motivo: "error" };
  }
  const ajena = usuarioEsperado !== undefined && datos !== null && "usuario_id" in datos && String(datos.usuario_id) !== String(usuarioEsperado);
  if (status === 401 || status === 403 || (status === 200 && ajena)) {
    avisarSesionVencida();
    return { ok: false, motivo: "sesion" };
  }
  if (status !== 200 || !datos) return { ok: false, motivo: "error" };
  return { ok: true, datos };
}
