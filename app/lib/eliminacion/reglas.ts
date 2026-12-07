/**
 * ELIMINACIÓN DE CUENTAS — reglas puras (sin base de datos ni red), compartidas por las rutas y la UI.
 *
 * Fuente de verdad de la ejecución: la función SQL `ejecutar_eliminacion_cuenta` (supabase/migrations/
 * 20261203_eliminacion_cuentas_funciones.sql). Las listas de este archivo DEBEN coincidir con las del SQL: lo verifica
 * supabase/tests/eliminacionCuentas.test.mjs.
 *
 * Plazo legal: Ley 25.326, art. 16 — la supresión debe hacerse dentro de los 5 días hábiles de recibido el reclamo
 * (configurable en `configuracion_eliminacion.plazo_dias_habiles`). Si no corresponde suprimir algo (obligación legal,
 * económica o contractual), se registra como EXCEPCIÓN justificada en la solicitud.
 */

export const ESTADOS_SOLICITUD = ["pendiente_verificacion", "confirmada", "ejecutada", "cancelada", "rechazada"] as const;
export type EstadoSolicitud = (typeof ESTADOS_SOLICITUD)[number];

/** Solicitudes abiertas (una sola por usuario: índice único parcial en la base). */
export const ESTADOS_ABIERTOS: readonly EstadoSolicitud[] = ["pendiente_verificacion", "confirmada"];

/** Estados de viaje que todavía obligan al CLIENTE (misma lista que panel-cliente + Incidencia). */
export const ESTADOS_ACTIVOS_CLIENTE = [
  "pendiente_pago", "pendiente", "Chofer asignado", "En camino", "Carga retirada",
  "En ruta", "Descarga completada", "Cancelado por chofer", "Incidencia",
] as const;

/** Estados de viaje que todavía obligan al TRANSPORTISTA. */
export const ESTADOS_ACTIVOS_CHOFER = [
  "Chofer asignado", "En camino", "Carga retirada", "En ruta", "Descarga completada", "Incidencia",
] as const;

/** Columnas de `usuarios` que se CONSERVAN (técnicas, sin datos personales identificatorios). */
export const COLUMNAS_USUARIOS_CONSERVAR = [
  "id", "rol", "created_at", "acepta_terminos", "fecha_aceptacion_terminos",
  "estado_validacion", "estado_aprobacion", "estado_doc", "eliminado", "online", "anonimizado_at",
] as const;

/** Columnas de `usuarios` que se ANONIMIZAN al ejecutar (todas las demás). */
export const COLUMNAS_USUARIOS_ANONIMIZAR = [
  "nombre", "email", "password", "telefono", "cuit", "contacto", "direccion", "deposito",
  "dni", "cuit_cuil", "licencia", "cnrt_ruta", "antecedentes", "patente", "vehiculo",
  "capacidad_carga", "seguro_vehiculo", "seguro_carga", "vtv_rto", "metodo_cobro",
  "alias_cbu_cvu", "titular_cuenta", "banco_billetera", "zona_operativa",
  "bateria_nivel", "bateria_cargando", "ultima_senal_at", "categoria_legal",
  "tipo_vehiculo", "tipo_carroceria", "navegador_preferido", "vehiculo_activo_id",
] as const;

/** Columnas que una clasificación no cubre (debe ser vacío para poder ejecutar). */
export function columnasSinClasificar(columnas: readonly string[]): string[] {
  const conocidas = new Set<string>([...COLUMNAS_USUARIOS_CONSERVAR, ...COLUMNAS_USUARIOS_ANONIMIZAR]);
  return columnas.filter((c) => !conocidas.has(c)).sort();
}

/** Motivos que impiden ejecutar HOY (los calcula `eliminacion_evaluar_bloqueos` en la base). */
export const TEXTO_BLOQUEO: Record<string, string> = {
  usuario_inexistente:          "La cuenta no existe.",
  rol_admin:                    "Las cuentas de administración se dan de baja por otro procedimiento.",
  viaje_activo_cliente:         "Tenés viajes publicados o en curso. Finalizalos o cancelalos desde la app.",
  viaje_activo_transportista:   "Tenés viajes asignados o en curso. Completalos antes de la baja.",
  pago_en_revision:             "Hay un pago en revisión. TILA lo resolverá antes de la baja.",
  conciliacion_pendiente:       "TILA debe conciliar liquidaciones o reintegros pendientes antes de la baja.",
  titular_empresa_con_miembros: "Sos titular de una empresa con otros miembros activos. Transferí la titularidad o desvinculá a los miembros.",
  reclamo_abierto:              "Hay un reclamo abierto vinculado a la cuenta. Se ejecutará cuando se resuelva.",
};

export interface Bloqueo { codigo: string; cantidad?: number }

export function describirBloqueos(bloqueos: unknown): Array<{ codigo: string; texto: string; cantidad?: number }> {
  if (!Array.isArray(bloqueos)) return [];
  return bloqueos
    .filter((b): b is Bloqueo => !!b && typeof (b as Bloqueo).codigo === "string")
    .map((b) => ({ codigo: b.codigo, texto: TEXTO_BLOQUEO[b.codigo] ?? "Hay una obligación pendiente de resolución.",
      ...(typeof b.cantidad === "number" ? { cantidad: b.cantidad } : {}) }));
}

// ── Plazos en días hábiles (hora de Argentina, UTC−3 sin horario de verano) ─────────────────────────────────────────

const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MS_DIA = 86_400_000;

/** Fecha calendario (YYYY-MM-DD) en Argentina para un instante. */
export function fechaArgentina(instante: Date): string {
  return new Date(instante.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Suma `dias` días hábiles a una fecha (YYYY-MM-DD): cuenta desde el día SIGUIENTE, saltea sábados, domingos y los
 * feriados configurados. `dias` ≤ 0 devuelve la misma fecha.
 */
export function sumarDiasHabiles(desde: string, dias: number, feriados: readonly string[] = []): string {
  if (!RE_FECHA.test(desde)) throw new Error(`fecha inválida: ${desde}`);
  const libres = new Set(feriados.filter((f) => RE_FECHA.test(f)));
  let t = Date.parse(`${desde}T00:00:00Z`);
  let restantes = Math.max(0, Math.floor(dias));
  while (restantes > 0) {
    t += MS_DIA;
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6 || libres.has(d.toISOString().slice(0, 10))) continue;
    restantes -= 1;
  }
  return new Date(t).toISOString().slice(0, 10);
}

/** Fecha límite del art. 16: N días hábiles desde la RECEPCIÓN de la solicitud. */
export function fechaLimite(recibida: Date, plazoDiasHabiles: number, feriados: readonly string[] = []): string {
  return sumarDiasHabiles(fechaArgentina(recibida), plazoDiasHabiles, feriados);
}

/** ¿Venció el plazo sin ejecutar? (para alertar en el panel). */
export function plazoVencido(fechaLimiteYmd: string | null | undefined, ahora: Date): boolean {
  return !!fechaLimiteYmd && RE_FECHA.test(fechaLimiteYmd) && fechaArgentina(ahora) > fechaLimiteYmd;
}

// ── Transiciones permitidas por acción ──────────────────────────────────────────────────────────────────────────────

export type AccionSolicitud =
  | "cancelar" | "verificar" | "rechazar" | "ejecutar" | "confirmar_conciliacion" | "registrar_excepcion" | "reevaluar";

const DESDE: Record<AccionSolicitud, readonly EstadoSolicitud[]> = {
  cancelar:               ["pendiente_verificacion", "confirmada"],
  verificar:              ["pendiente_verificacion"],
  rechazar:               ["pendiente_verificacion", "confirmada"],
  ejecutar:               ["confirmada"],
  confirmar_conciliacion: ["pendiente_verificacion", "confirmada"],
  registrar_excepcion:    ["confirmada"],
  reevaluar:              ["confirmada"],
};

export function accionPermitida(accion: AccionSolicitud, estado: string): boolean {
  return (DESDE[accion] as readonly string[]).includes(estado);
}

/** Estados desde los que una acción puede partir (para UPDATE condicionales: evitan carreras entre dos admins). */
export function estadosDesde(accion: AccionSolicitud): EstadoSolicitud[] {
  return [...DESDE[accion]];
}

// ── Utilidades ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizarEmail(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const e = email.trim().toLowerCase();
  return e.length >= 3 && e.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(e) ? e : null;
}

/** Email con el que queda la cuenta anonimizada (único: lleva el id técnico; dominio reservado .invalid). */
export function emailAnonimizado(usuarioId: string): string {
  return `baja-${usuarioId}@eliminado.invalid`;
}

/** Número de solicitud legible para el usuario y el soporte. */
export function numeroSolicitud(id: number | string): string {
  return `BAJA-${String(id).padStart(6, "0")}`;
}

/** Texto libre acotado (motivos y notas): recorta y limita. `null` si queda vacío. */
export function textoAcotado(valor: unknown, max: number): string | null {
  if (typeof valor !== "string") return null;
  const t = valor.trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : null;
}

/** Confirmación textual que exige el panel para ejecutar (acción irreversible). */
export const CONFIRMACION_EJECUTAR = "ELIMINAR";

/** Mensaje genérico del formulario público (no revela si el email existe ni por qué falló). */
export const MENSAJE_WEB_NO_VERIFICADO =
  "No pudimos verificar los datos. Revisá el email y la contraseña, o usá el procedimiento por correo electrónico.";
