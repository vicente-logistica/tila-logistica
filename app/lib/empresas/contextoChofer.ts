import { usuarioDeSesion, RE_UUID, type ClienteDb } from "./autorizarEmpresa.ts";
import { permisosEfectivos, esTipoEmpresa, type RolEmpresa } from "./permisos.ts";
import { validarCampos } from "./consultasEmpresa.ts";
import { ESTADOS_VIAJE_ACTIVOS } from "./estadosViaje.ts";

/**
 * CONTEXTO OPERATIVO del chofer ("operando como"): independiente o en nombre de una empresa transportista.
 *
 *   · Sin fila en chofer_contexto (o con empresa_id NULL) = INDEPENDIENTE, con usuarios.vehiculo_activo_id: exactamente
 *     el comportamiento actual de TILA. Ningún chofer existente cambia nada.
 *   · En contexto de empresa, TODO se revalida en el servidor cada vez que se resuelve (no alcanza con haberlo elegido):
 *     chofer aprobado, pertenencia activa con rol `chofer`, empresa transportista APROBADA y sin documentación vencida,
 *     vehículo de ESA empresa, aprobado, disponible y con seguro y VTV/RTO vigentes, y habilitación vigente chofer↔vehículo.
 *     Si algo dejó de cumplirse, el contexto es `invalido` (las operaciones deben rechazarse; no se cae en silencio a
 *     independiente).
 *   · El usuario siempre es el de la sesión. El body solo puede traer empresa_id y vehiculo_id, que se validan contra
 *     las pertenencias y la flota del usuario.
 */

export type ContextoChofer =
  | { modo: "independiente"; empresaId: null; vehiculoId: number | null }
  | { modo: "empresa"; empresaId: string; vehiculoId: number; politicaAceptacion: string }
  | { modo: "invalido"; empresaId: string | null; vehiculoId: number | null; motivo: string };

type Fallo = { ok: false; status: 400 | 401 | 403 | 404 | 409 | 500; error: string };

const hoyISO = (ahora: Date) => ahora.toISOString().slice(0, 10);
const vigente = (fecha: unknown, hoy: string) => typeof fecha === "string" && fecha.slice(0, 10) >= hoy;

/** Valida que el chofer pueda operar para `empresaId` con `vehiculoId`. Devuelve null si todo está bien, o el motivo. */
export async function motivoContextoInvalido(
  db: ClienteDb,
  usuario: { id: string; rol: string | null; estado_aprobacion: string | null },
  empresaId: string,
  vehiculoId: number,
  ahora: Date = new Date(),
): Promise<string | null> {
  const hoy = hoyISO(ahora);
  if (usuario.rol !== "chofer") return "Solo una cuenta de chofer puede operar como chofer de una empresa.";
  if (usuario.estado_aprobacion !== "aprobado") return "Tu cuenta de chofer todavía no está aprobada por TILA.";

  const m = await db.from("empresa_miembros").select("empresa_id, usuario_id, roles, estado")
    .eq("empresa_id", empresaId).eq("usuario_id", usuario.id).maybeSingle();
  if (m.error) return "No se pudo verificar la pertenencia a la empresa.";
  if (!m.data || String(m.data.usuario_id) !== usuario.id || String(m.data.empresa_id) !== empresaId) return "No pertenecés a esa empresa.";

  const e = await db.from("empresas").select("id, tipo, estado_verificacion, politica_aceptacion").eq("id", empresaId).maybeSingle();
  if (e.error || !e.data || String(e.data.id) !== empresaId || !esTipoEmpresa(e.data.tipo)) return "No pertenecés a esa empresa.";
  if (e.data.tipo !== "transportista") return "Esa empresa no es una transportista.";
  const roles = Array.isArray(m.data.roles) ? (m.data.roles as RolEmpresa[]) : [];
  const permisos = permisosEfectivos({ tipo: e.data.tipo, estadoEmpresa: e.data.estado_verificacion, estadoMiembro: m.data.estado, roles });
  if (!permisos.has("conducir")) {
    if (m.data.estado !== "activo") return "Tu vínculo con la empresa no está activo.";
    if (!roles.includes("chofer")) return "No tenés el rol de chofer en esa empresa.";
    return "La empresa debe estar verificada por TILA antes de operar transportes.";
  }

  const d = await db.from("documentacion_empresa").select("empresa_id, tipo, vencimiento, estado_validacion").eq("empresa_id", empresaId);
  if (d.error) return "No se pudo verificar la documentación de la empresa.";
  const vencida = (d.data ?? []).find((x: { empresa_id: string; vencimiento: string | null }) =>
    String(x.empresa_id) === empresaId && x.vencimiento && !vigente(x.vencimiento, hoy));
  if (vencida) return `La empresa tiene documentación vencida (${vencida.tipo}).`;

  const v = await db.from("vehiculos")
    .select("id, empresa_id, estado_validacion, disponibilidad, seguro_vencimiento, vtv_rto_vencimiento").eq("id", vehiculoId).maybeSingle();
  if (v.error) return "No se pudo verificar el vehículo.";
  if (!v.data || String(v.data.empresa_id) !== empresaId) return "Ese vehículo no pertenece a la empresa.";
  if (v.data.estado_validacion !== "aprobado") return "El vehículo todavía no está aprobado por TILA.";
  if (v.data.disponibilidad !== "disponible") return "El vehículo no está disponible (mantenimiento o fuera de servicio).";
  if (!vigente(v.data.seguro_vencimiento, hoy) || !vigente(v.data.vtv_rto_vencimiento, hoy)) return "El vehículo tiene el seguro o la VTV/RTO vencidos o sin cargar.";

  const h = await db.from("flota_habilitaciones").select("empresa_id, chofer_id, vehiculo_id, desde, hasta")
    .eq("empresa_id", empresaId).eq("chofer_id", usuario.id).eq("vehiculo_id", vehiculoId);
  if (h.error) return "No se pudo verificar la habilitación.";
  const t = ahora.getTime();
  const habilitado = (h.data ?? []).some((x: { empresa_id: string; chofer_id: string; vehiculo_id: number; desde: string; hasta: string | null }) =>
    String(x.empresa_id) === empresaId && String(x.chofer_id) === usuario.id && Number(x.vehiculo_id) === vehiculoId
    && Date.parse(x.desde) <= t && (x.hasta === null || Date.parse(x.hasta) > t));
  if (!habilitado) return "No estás habilitado para manejar ese vehículo de la empresa.";
  return null;
}

/** Contexto actual del chofer de la sesión, revalidado. */
export async function resolverContextoChofer(db: ClienteDb, userId: string | null, ahora: Date = new Date()):
  Promise<{ ok: true; contexto: ContextoChofer } | Fallo> {
  const u = await usuarioDeSesion(db, userId);
  if (!u.ok) return u;
  if (u.usuario.rol !== "chofer") return { ok: false, status: 403, error: "Solo para cuentas de chofer." };

  const c = await db.from("chofer_contexto").select("usuario_id, empresa_id, vehiculo_id").eq("usuario_id", u.usuario.id).maybeSingle();
  if (c.error) return { ok: false, status: 500, error: "Error interno" };
  const fila = c.data && String(c.data.usuario_id) === u.usuario.id ? c.data : null;
  if (!fila || !fila.empresa_id) {
    return { ok: true, contexto: { modo: "independiente", empresaId: null, vehiculoId: u.usuario.vehiculo_activo_id } };
  }
  const empresaId = String(fila.empresa_id);
  const vehiculoId = fila.vehiculo_id === null || fila.vehiculo_id === undefined ? null : Number(fila.vehiculo_id);
  if (vehiculoId === null) return { ok: true, contexto: { modo: "invalido", empresaId, vehiculoId: null, motivo: "Elegí un vehículo de la empresa." } };
  const motivo = await motivoContextoInvalido(db, u.usuario, empresaId, vehiculoId, ahora);
  if (motivo) return { ok: true, contexto: { modo: "invalido", empresaId, vehiculoId, motivo } };
  const e = await db.from("empresas").select("id, politica_aceptacion").eq("id", empresaId).maybeSingle();
  return { ok: true, contexto: { modo: "empresa", empresaId, vehiculoId, politicaAceptacion: e.data?.politica_aceptacion ?? "ambos" } };
}

/**
 * Cambio de contexto pedido por el chofer de la sesión. Body: { empresa_id: uuid | null, vehiculo_id?: number | null }.
 *   · empresa_id null → independiente (vehiculo_id debe faltar o ser null).
 *   · Bloqueado mientras el chofer tenga viajes en curso (de cualquier contexto).
 *   · Un vehículo de empresa no puede quedar elegido por dos choferes a la vez.
 *   · Se guarda SIEMPRE para el usuario de la sesión (upsert por usuario_id); nunca para otro.
 */
export async function procesarCambioContexto(db: ClienteDb, userId: string | null, body: unknown, ahora: Date = new Date()):
  Promise<{ ok: true; contexto: ContextoChofer } | Fallo> {
  const u = await usuarioDeSesion(db, userId);
  if (!u.ok) return u;
  if (u.usuario.rol !== "chofer") return { ok: false, status: 403, error: "Solo para cuentas de chofer." };

  const v = validarCampos(body, ["empresa_id", "vehiculo_id"]);
  if (!v.ok) return { ok: false, status: 400, error: v.error };
  const empresaId = v.datos.empresa_id ?? null;
  const vehiculoId = v.datos.vehiculo_id ?? null;
  if (empresaId !== null && (typeof empresaId !== "string" || !RE_UUID.test(empresaId))) return { ok: false, status: 400, error: "empresa_id inválido" };
  if (vehiculoId !== null && !(typeof vehiculoId === "number" && Number.isSafeInteger(vehiculoId) && vehiculoId > 0)) return { ok: false, status: 400, error: "vehiculo_id inválido" };
  if (empresaId === null && vehiculoId !== null) return { ok: false, status: 400, error: "En modo independiente el vehículo es tu vehículo activo (no se envía vehiculo_id)." };
  if (empresaId !== null && vehiculoId === null) return { ok: false, status: 400, error: "Elegí un vehículo de la empresa." };

  const a = await db.from("cargas").select("id, chofer_id, estado").eq("chofer_id", u.usuario.id).in("estado", [...ESTADOS_VIAJE_ACTIVOS]);
  if (a.error) return { ok: false, status: 500, error: "Error interno" };
  if ((a.data ?? []).some((x: { chofer_id: unknown }) => String(x.chofer_id) === u.usuario.id)) {
    return { ok: false, status: 409, error: "No podés cambiar de contexto con viajes en curso." };
  }

  if (empresaId !== null) {
    const motivo = await motivoContextoInvalido(db, u.usuario, empresaId as string, vehiculoId as number, ahora);
    if (motivo) return { ok: false, status: 403, error: motivo };
    const ocupado = await db.from("chofer_contexto").select("usuario_id, vehiculo_id").eq("vehiculo_id", vehiculoId);
    if (ocupado.error) return { ok: false, status: 500, error: "Error interno" };
    if ((ocupado.data ?? []).some((x: { usuario_id: string }) => String(x.usuario_id) !== u.usuario.id)) {
      return { ok: false, status: 409, error: "Ese vehículo ya lo está usando otro chofer de la empresa." };
    }
  }

  const fila = { usuario_id: u.usuario.id, empresa_id: empresaId, vehiculo_id: vehiculoId };
  const w = await db.from("chofer_contexto").upsert(fila, { onConflict: "usuario_id" });
  if (w.error) return { ok: false, status: 500, error: "Error interno" };
  const r = await resolverContextoChofer(db, u.usuario.id, ahora);
  return r;
}
