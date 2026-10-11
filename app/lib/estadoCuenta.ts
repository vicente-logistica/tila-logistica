/**
 * Estado de la CUENTA frente a una operación (revisión final pre-fase 5). Cierra el hueco de las sesiones viejas: el login
 * bloquea cuentas suspendidas, pero quien ya tenía una sesión (cookie de 90 días o el localStorage de siempre) seguía
 * operando. Cada ruta que opera vuelve a mirar el estado EN LA BASE.
 *
 *   · "nueva"    — crea una operación: aceptar o listar cargas, ponerse en línea, publicar, republicar, cotizar, pagar.
 *                  Chofer: solo `aprobado` (lo mismo que exige el login). Cliente: todo menos `suspendido`.
 *   · "en_curso" — continúa algo ya existente: avanzar/terminar un viaje aceptado, GPS, evidencias, cobrar un viaje
 *                  finalizado, cancelar una carga propia, ver el historial. Se permite aunque la cuenta esté suspendida
 *                  (no se abandona una carga en viaje; el cliente suspendido consulta y cancela). Solo bloquea `eliminado`.
 */
export type TipoOperacion = "nueva" | "en_curso";

export interface CuentaParaOperar {
  rol?: string | null;
  eliminado?: boolean | null;
  estado_aprobacion?: string | null;
}

export const MENSAJE_SUSPENDIDA = "Tu cuenta está suspendida. Contactá al administrador para reactivarla.";

/** Motivo por el que la cuenta NO puede hacer la operación, o `null` si puede. */
export function motivoBloqueoCuenta(u: CuentaParaOperar | null | undefined, op: TipoOperacion): string | null {
  if (!u) return "No autorizado";
  if (u.eliminado) return "Esta cuenta ha sido eliminada.";
  if (op === "en_curso") return null;
  const estado = String(u.estado_aprobacion ?? "pendiente");
  if (u.rol === "chofer" && estado !== "aprobado") {
    return estado === "suspendido" ? MENSAJE_SUSPENDIDA : "Tu cuenta de chofer no está habilitada para operar.";
  }
  if (estado === "suspendido") return MENSAJE_SUSPENDIDA;
  return null;
}

/** ¿La cuenta está suspendida? (para exigir sesión estricta y auditar lo que todavía puede hacer). */
export const cuentaSuspendida = (u: CuentaParaOperar | null | undefined) => u?.estado_aprobacion === "suspendido";
