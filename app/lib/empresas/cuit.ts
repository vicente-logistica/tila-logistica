/**
 * Validación de CUIT (Argentina): 11 dígitos, prefijo de tipo válido y dígito verificador (módulo 11).
 * Solo valida el formato y el dígito; la verificación contra la constancia la hace el admin (no hay consulta a AFIP).
 */

const PESOS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;
/** Prefijos de persona humana (20, 23, 24, 27) y jurídica (30, 33, 34). */
export const PREFIJOS_CUIT = ["20", "23", "24", "27", "30", "33", "34"] as const;

export type ResultadoCuit = { ok: true; cuit: string } | { ok: false; error: string };

/** Quita guiones, puntos y espacios. No inventa dígitos. */
export function normalizarCuit(entrada: unknown): string {
  return typeof entrada === "string" ? entrada.replace(/[\s.\-]/g, "") : "";
}

export function digitoVerificadorCuit(diez: string): number | null {
  if (!/^[0-9]{10}$/.test(diez)) return null;
  const suma = PESOS.reduce((acc, p, i) => acc + p * Number(diez[i]), 0);
  const resto = 11 - (suma % 11);
  if (resto === 11) return 0;
  if (resto === 10) return null; // combinación que AFIP no asigna
  return resto;
}

export function validarCuit(entrada: unknown): ResultadoCuit {
  const cuit = normalizarCuit(entrada);
  if (!/^[0-9]{11}$/.test(cuit)) return { ok: false, error: "El CUIT debe tener 11 dígitos." };
  if (!(PREFIJOS_CUIT as readonly string[]).includes(cuit.slice(0, 2))) return { ok: false, error: "El CUIT tiene un prefijo inválido." };
  const dv = digitoVerificadorCuit(cuit.slice(0, 10));
  if (dv === null || dv !== Number(cuit[10])) return { ok: false, error: "El CUIT no es válido (dígito verificador incorrecto)." };
  return { ok: true, cuit };
}

/** 30500010912 → "30-50001091-2" (solo para mostrar). */
export function formatearCuit(cuit: string): string {
  return /^[0-9]{11}$/.test(cuit) ? `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit[10]}` : cuit;
}
