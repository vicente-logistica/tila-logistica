/**
 * Estado de la CUENTA frente a una operación (revisión final pre-fase 5). Cierra el hueco de las sesiones viejas: el login
 * bloquea cuentas suspendidas, pero quien ya tenía una sesión (cookie de 90 días o el localStorage de siempre) seguía
 * operando. Cada ruta que opera vuelve a mirar el estado EN LA BASE.
 *
 *   · "nueva"    — crea una operación: aceptar o listar cargas, ponerse en línea, publicar, republicar, cotizar, pagar.
 *                  Chofer: solo `aprobado` (lo mismo que exige el login). Cliente: todo menos `suspendido` o `bloqueado`.
 *   · "en_curso" — continúa algo ya existente: avanzar/terminar un viaje aceptado, GPS, evidencias, paradas, cobrar un
 *                  viaje finalizado, cancelar una carga propia, ver el historial, el chat de un viaje en curso. Se permite
 *                  aunque la cuenta esté suspendida (no se abandona una carga en viaje; decisión 2026-10-11). Bloquea
 *                  `eliminado` y `bloqueado`.
 *
 * `bloqueado` = BLOQUEO OPERATIVO INMEDIATO que decide un admin (fraude, riesgo grave o disposición legal): corta también lo
 * que está en curso y el admin reasigna los viajes (POST /api/admin/cargas/liberar). No borra datos ni historial.
 */
export type TipoOperacion = "nueva" | "en_curso";

export interface CuentaParaOperar {
  rol?: string | null;
  eliminado?: boolean | null;
  estado_aprobacion?: string | null;
}

export const MENSAJE_SUSPENDIDA = "Tu cuenta está suspendida. Contactá al administrador para reactivarla.";
export const MENSAJE_BLOQUEADA = "Tu cuenta está bloqueada por el administrador. Contactá a TILA.";

/** Estados de cuenta que impiden iniciar sesión e iniciar operaciones (para cualquier rol). */
export const ESTADOS_SIN_OPERACION_NUEVA = ["suspendido", "bloqueado"];

/** Motivo por el que la cuenta NO puede hacer la operación, o `null` si puede. */
export function motivoBloqueoCuenta(u: CuentaParaOperar | null | undefined, op: TipoOperacion): string | null {
  if (!u) return "No autorizado";
  if (u.eliminado) return "Esta cuenta ha sido eliminada.";
  const estado = String(u.estado_aprobacion ?? "pendiente");
  if (estado === "bloqueado") return MENSAJE_BLOQUEADA;
  if (op === "en_curso") return null;
  if (u.rol === "chofer" && estado !== "aprobado") {
    return estado === "suspendido" ? MENSAJE_SUSPENDIDA : "Tu cuenta de chofer no está habilitada para operar.";
  }
  if (estado === "suspendido") return MENSAJE_SUSPENDIDA;
  return null;
}

/** ¿La cuenta está suspendida? (para exigir sesión estricta y auditar lo que todavía puede hacer). */
export const cuentaSuspendida = (u: CuentaParaOperar | null | undefined) => u?.estado_aprobacion === "suspendido";
