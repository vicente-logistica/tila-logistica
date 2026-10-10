import { resolverUsuario, type EntornoAuth, type MotivoRechazo } from "./sesion.ts";

/**
 * Identidad ESTRICTA para las rutas nuevas (módulo de empresas y siguientes).
 *
 * Generaliza el patrón de app/lib/adminComisiones.ts: siempre el camino `strict` de resolverUsuario, sin importar
 * TILA_AUTH_MODE global. Solo vale una sesión firmada (cookie HttpOnly `tila_sesion` o Bearer) con control de origen
 * en métodos que modifican. El header `x-user-id` se IGNORA siempre. Sin TILA_SESSION_SECRET rechaza
 * (config_incompleta): nunca cae al header.
 *
 * No cambia ninguna ruta existente: solo lo usan rutas nuevas.
 */
export type ResultadoSesion =
  | { ok: true; userId: string }
  | { ok: false; status: 401; body: { error: string; motivo: MotivoRechazo | null } };

/**
 * `permitirAlcanceRegistro`: también acepta la sesión firmada de alcance "registro" (30 min tras el alta de chofer), solo
 * para las rutas de subida de documentación del alta. Sigue siendo una sesión FIRMADA: nunca el header.
 */
export function requerirSesion(req: Request, env: EntornoAuth = process.env, op: { permitirAlcanceRegistro?: boolean } = {}): ResultadoSesion {
  const r = resolverUsuario(req, { env: { ...env, TILA_AUTH_MODE: "strict" }, permitirAlcanceRegistro: op.permitirAlcanceRegistro === true });
  if (r.userId && r.fuente !== "legacy-header") return { ok: true, userId: r.userId };
  return {
    ok: false,
    status: 401,
    body: {
      error: r.motivo === "config_incompleta"
        ? "Sesión segura no configurada en el servidor (falta TILA_SESSION_SECRET)."
        : "Se requiere una sesión segura: cerrá sesión y volvé a iniciarla.",
      motivo: r.motivo,
    },
  };
}
