import { motivoBloqueoCuenta, type CuentaParaOperar } from "./estadoCuenta.ts";
import { ESTADOS_EN_CURSO, ESTADO_INCIDENCIA } from "./liberarViaje.ts";

/**
 * Chat según el estado de la cuenta (decisión 2026-10-11):
 *   · eliminada o bloqueada → no escribe;
 *   · suspendida → no inicia conversaciones nuevas: solo escribe sobre un viaje EN CURSO (chofer asignado, retiro, ruta,
 *     descarga, o en incidencia mientras el admin la resuelve) y la ruta lo audita. Leer el historial del chat sigue permitido.
 * Los admins (no eliminados ni bloqueados) no se rigen por la regla de suspensión (supervisión). La pertenencia al viaje la valida la ruta antes de llamar acá.
 */
export const MENSAJE_CHAT_SUSPENDIDA =
  "Tu cuenta está suspendida: solo podés escribir sobre un viaje en curso. Contactá al administrador para reactivarla.";

export function motivoChatCuenta(u: CuentaParaOperar | null | undefined, carga: { estado?: string | null }): string | null {
  const bloqueo = motivoBloqueoCuenta(u, "en_curso");
  if (bloqueo) return bloqueo;
  if (u?.rol === "admin") return null;
  const enCurso = (ESTADOS_EN_CURSO as readonly string[]).includes(String(carga.estado)) || carga.estado === ESTADO_INCIDENCIA;
  if (u?.estado_aprobacion === "suspendido" && !enCurso) {
    return MENSAJE_CHAT_SUSPENDIDA;
  }
  return null;
}
