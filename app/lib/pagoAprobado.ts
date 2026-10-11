/**
 * Campos que escribe el webhook de Mercado Pago cuando un pago queda aprobado.
 *
 * Una carga se publica como "pendiente" con `pago_estado = "pendiente_pago"` y un chofer puede aceptarla antes de que se
 * acredite el pago. Antes el webhook escribía SIEMPRE `estado: "pendiente"`: si el pago llegaba tarde, un viaje en curso
 * (incluso con la carga retirada o en incidencia) volvía a "pendiente". Ahora solo se publica (estado "pendiente") una
 * carga que todavía no tiene chofer y sigue en un estado previo a la asignación; en cualquier otro caso solo se registra el
 * pago, sin tocar el viaje (2026-10-11).
 */
export const ESTADOS_PREVIOS_A_ASIGNACION = ["pendiente_pago", "pendiente"];

export function camposPagoAprobado(
  carga: { estado?: string | null; chofer_id?: string | null },
  paymentId: string,
): Record<string, unknown> {
  const sinAsignar = !carga.chofer_id && (!carga.estado || ESTADOS_PREVIOS_A_ASIGNACION.includes(carga.estado));
  return {
    ...(sinAsignar ? { estado: "pendiente" } : {}),
    pagado_cliente: true,
    mp_status:      "approved",
    mp_payment_id:  paymentId,
    pago_estado:    "pagado",
  };
}
