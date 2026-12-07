export const VERSIONES_LEGALES = {
  terminos:               "2026-12",
  privacidad:             "2026-12",
  contrato_transportista: "2026-12",
} as const;

export type TipoDocumentoLegal = keyof typeof VERSIONES_LEGALES;
