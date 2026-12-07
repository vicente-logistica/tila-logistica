/**
 * Verificación de identidad para solicitudes de eliminación (SOLO SERVIDOR: usa node:crypto y bcrypt).
 *
 * Misma regla que /api/auth/login: hash bcrypt o, para cuentas viejas, contraseña en texto plano (comparación en tiempo
 * constante). A diferencia del login, NO rehashea: una solicitud de baja no debe modificar la cuenta.
 */
import bcrypt from "bcryptjs";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Hash bcrypt de una contraseña que nadie conoce: iguala el tiempo de respuesta cuando el email no existe. */
// (generado con una contraseña aleatoria descartada; costo 10 = el mismo que usan las altas y el login)
const HASH_FICTICIO = "$2b$10$jVLZ84R97Yuqrre4.2FiWe8hVMnzY8NkX/o/KO7C4xFgInI1YcLZC";

export async function verificarPassword(almacenada: unknown, ingresada: unknown): Promise<boolean> {
  if (typeof ingresada !== "string" || ingresada.length === 0 || ingresada.length > 200) {
    await bcrypt.compare("x", HASH_FICTICIO).catch(() => false);
    return false;
  }
  if (typeof almacenada !== "string" || almacenada.length === 0) {
    // Cuenta sin contraseña (p. ej. anonimizada): nunca coincide; mismo costo que un hash real.
    await bcrypt.compare(ingresada, HASH_FICTICIO).catch(() => false);
    return false;
  }
  if (almacenada.startsWith("$2")) {
    try { return await bcrypt.compare(ingresada, almacenada); } catch { return false; }
  }
  // Legacy: texto plano. Comparación en tiempo constante sobre longitudes iguales.
  await bcrypt.compare(ingresada, HASH_FICTICIO).catch(() => false);
  const a = Buffer.from(almacenada, "utf8");
  const b = Buffer.from(ingresada, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Tiempo equivalente a verificar una contraseña (para respuestas de "email inexistente"). */
export async function costoVerificacionFicticio(): Promise<void> {
  await bcrypt.compare("x", HASH_FICTICIO).catch(() => false);
}

/**
 * Clave HMAC-SHA256 (hex) para contar intentos sin guardar el email ni la IP en claro. `tipo` separa espacios
 * ("cuenta", "origen", "usuario") para que el mismo valor no colisione entre ellos.
 */
export function claveIntento(secreto: string, tipo: "cuenta" | "origen" | "usuario", valor: string): string {
  return createHmac("sha256", secreto).update(`eliminacion:${tipo}:${valor}`).digest("hex");
}

/** IP del cliente según el proxy (Vercel). Solo se usa para derivar una clave HMAC; nunca se guarda ni se loguea. */
export function ipDeRequest(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || req.headers.get("x-real-ip") || null;
}
