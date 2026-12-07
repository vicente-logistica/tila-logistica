/**
 * El trigger de E2 (`impedir_operacion_nueva_con_baja`) rechaza publicar o tomar viajes nuevos cuando la cuenta tiene una
 * solicitud de eliminación confirmada (RAISE 'TILA_BAJA_CONFIRMADA: …'). Estas utilidades traducen ese rechazo a una
 * respuesta clara (403) en lugar de un 500 genérico o un "ya fue tomado".
 */
export const CODIGO_BAJA_CONFIRMADA = "baja_confirmada";

export const MENSAJE_BAJA_CONFIRMADA =
  "Tu cuenta tiene una solicitud de eliminación confirmada: no podés publicar ni tomar viajes nuevos. " +
  "Los viajes en curso siguen normalmente. Si querés seguir usando TILA, cancelá la solicitud desde Eliminar cuenta.";

export function esBajaConfirmada(error: unknown): boolean {
  const e = error as { message?: unknown; details?: unknown } | null;
  return !!e && /TILA_BAJA_CONFIRMADA/.test(`${String(e.message ?? "")} ${String(e.details ?? "")}`);
}
