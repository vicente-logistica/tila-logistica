"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import BotonCerrarSesion from "../components/BotonCerrarSesion";
import DocumentacionEmpresa from "../components/empresas/DocumentacionEmpresa";
import { useModuloEmpresas, useMisEmpresas, type EmpresaDelUsuario } from "../hooks/useMisEmpresas";

/**
 * Panel de EMPRESA TRANSPORTISTA (fase 4): datos, política de aceptación, documentación, miembros e invitaciones.
 *   · Sirve para cualquier cuenta que pertenezca a una transportista (chofer, cuenta `empresa`, dador): la identidad es la
 *     sesión firmada y el servidor decide la empresa y los permisos en cada pedido.
 *   · Con varias empresas, un selector permite elegir cuál ver.
 *   · Mientras TILA no apruebe la empresa no hay operaciones de transporte (lo impone el servidor).
 */
const CAMPO = "w-full bg-black border border-zinc-700 text-white p-3 rounded-xl outline-none focus:border-yellow-400";
const TARJETA = "bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3";
const ESTADOS: Record<string, { texto: string; clase: string }> = {
  pendiente:  { texto: "En verificación", clase: "text-yellow-400 border-yellow-400" },
  aprobada:   { texto: "Verificada", clase: "text-green-400 border-green-400" },
  rechazada:  { texto: "Rechazada", clase: "text-red-400 border-red-400" },
  suspendida: { texto: "Suspendida", clase: "text-red-400 border-red-400" },
};
const ROLES: Record<string, string> = { titular: "Titular", administrador: "Administrador", despachante: "Despachante", chofer: "Chofer" };
const POLITICAS: [string, string][] = [["ambos", "Choferes y despachantes"], ["chofer", "Solo los choferes"], ["despachante", "Solo los despachantes"]];
const PANEL_POR_ROL: Record<string, string> = { chofer: "/panel-chofer", cliente: "/panel-cliente" };

async function api(url: string, metodo = "GET", body?: unknown) {
  const r = await fetch(url, { method: metodo, cache: "no-store", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}

export default function PanelEmpresaPage() {
  const modulo = useModuloEmpresas();
  const { empresas, estado, rol, recargar } = useMisEmpresas(true);
  const [elegida, setElegida] = useState<string | null>(null);
  const transportistas = empresas.filter((e) => e.tipo === "transportista");
  const actual = transportistas.find((e) => e.empresa_id === elegida) ?? transportistas[0];
  const panelPropio = rol ? PANEL_POR_ROL[rol] : undefined;

  return (
    <main className="min-h-screen bg-black text-white px-4 py-8">
      <section className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="text-3xl font-black text-yellow-400">Mi empresa transportista</h1>
          {panelPropio
            ? <Link href={panelPropio} className="text-zinc-400 hover:text-yellow-400 text-sm">← Volver a mi panel</Link>
            : <BotonCerrarSesion />}
        </div>

        {!modulo.transportista || estado === "apagado" ? (
          <p className="text-zinc-400">La gestión de empresas transportistas todavía no está disponible.</p>
        ) : estado === "sin_sesion" ? (
          <p className="text-zinc-400">Por seguridad, <Link href="/login" className="text-yellow-400 hover:underline">ingresá</Link> de nuevo para gestionar tu empresa.</p>
        ) : estado === "cuenta_suspendida" ? (
          <p className="text-red-400">Tu cuenta está suspendida. Contactá a TILA para reactivarla.</p>
        ) : estado === "cargando" ? (
          <p className="text-zinc-500 animate-pulse">Cargando…</p>
        ) : estado === "error" ? (
          <p className="text-red-400">No se pudieron cargar tus empresas. Intentá de nuevo.</p>
        ) : (
          <>
            {transportistas.length > 1 && (
              <label className="block text-zinc-400 text-sm">
                Empresa
                <select value={actual?.empresa_id} onChange={(e) => setElegida(e.target.value)} className={`${CAMPO} mt-2`}>
                  {transportistas.map((e) => <option key={e.empresa_id} value={e.empresa_id}>{e.razon_social} — {e.roles.map((r) => ROLES[r] ?? r).join(", ")}</option>)}
                </select>
              </label>
            )}
            {empresas.some((e) => e.tipo === "dadora") && (
              <Link href="/mi-empresa" className="block text-sm text-zinc-400 hover:text-yellow-400">También sos parte de una empresa dadora de cargas → gestionarla</Link>
            )}
            {actual
              ? <PanelTransportista key={actual.empresa_id} pertenencia={actual} cuentaChofer={rol === "chofer"} alCambiar={recargar} />
              : <CrearTransportista cuentaChofer={rol === "chofer"} alTerminar={recargar} />}
            {!transportistas.some((e) => e.roles.includes("titular")) && actual && (
              <details className="text-sm text-zinc-500">
                <summary className="cursor-pointer hover:text-yellow-400">Registrar mi propia empresa transportista</summary>
                <div className="mt-3"><CrearTransportista cuentaChofer={rol === "chofer"} alTerminar={recargar} /></div>
              </details>
            )}
          </>
        )}
      </section>
    </main>
  );
}

// ── Alta desde una cuenta existente ──────────────────────────────────────────────────────────────────────────────────
function CrearTransportista({ cuentaChofer, alTerminar }: { cuentaChofer: boolean; alTerminar: () => Promise<void> }) {
  const [f, setF] = useState<Record<string, string>>({ politica_aceptacion: "ambos" });
  const [conduce, setConduce] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const campos: [string, string][] = [["cuit", "CUIT (11 dígitos)"], ["razon_social", "Razón social"], ["nombre_fantasia", "Nombre de fantasía (opcional)"],
    ["direccion_fiscal", "Dirección fiscal"], ["contacto_nombre", "Responsable"], ["telefono", "Teléfono"]];
  const enviar = async () => {
    setError(null); setEnviando(true);
    const r = await api("/api/empresas/transportista", "POST", { ...f, ...(cuentaChofer ? { conduce } : {}) });
    setEnviando(false);
    if (!r.ok) { setError(r.d.error ?? "No se pudo registrar la empresa"); return; }
    await alTerminar();
  };
  return (
    <div className={TARJETA}>
      <h2 className="text-xl font-black text-yellow-400">Registrá tu empresa transportista</h2>
      <p className="text-zinc-400 text-sm">Quedás como titular. TILA verifica la documentación antes de habilitar viajes de la empresa.</p>
      {campos.map(([k, l]) => <input key={k} placeholder={l} value={f[k] ?? ""} onChange={(e) => setF({ ...f, [k]: e.target.value })} className={CAMPO} />)}
      <label className="block text-zinc-400 text-sm">
        ¿Quién puede aceptar cargas para la empresa?
        <select value={f.politica_aceptacion} onChange={(e) => setF({ ...f, politica_aceptacion: e.target.value })} className={`${CAMPO} mt-2`}>
          {POLITICAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      {cuentaChofer && (
        <label className="flex items-center gap-3 text-sm text-zinc-300">
          <input type="checkbox" checked={conduce} onChange={(e) => setConduce(e.target.checked)} className="accent-yellow-400 w-4 h-4" />
          También manejo para mi empresa (con esta misma cuenta)
        </label>
      )}
      {error && <div className="bg-red-900/50 border border-red-700 text-red-300 text-sm rounded-2xl px-4 py-3">{error}</div>}
      <button onClick={enviar} disabled={enviando} className="bg-yellow-400 hover:bg-yellow-500 text-black font-black px-6 py-3 rounded-2xl">{enviando ? "Enviando…" : "Registrar empresa"}</button>
    </div>
  );
}

// ── Panel de una transportista ────────────────────────────────────────────────────────────────────────────────────────
type Empresa = Record<string, string | null>;

function PanelTransportista({ pertenencia, cuentaChofer, alCambiar }: { pertenencia: EmpresaDelUsuario; cuentaChofer: boolean; alCambiar: () => Promise<void> }) {
  const id = pertenencia.empresa_id;
  const [empresa, setEmpresa] = useState<Empresa | null>(null);
  const [permisos, setPermisos] = useState<string[]>(pertenencia.permisos);
  const [edicion, setEdicion] = useState<Record<string, string>>({});
  const [mensaje, setMensaje] = useState<string | null>(null);

  const aplicar = useCallback((r: Awaited<ReturnType<typeof api>>) => {
    if (!r.ok) { setMensaje(r.d.error ?? "No se pudo cargar la empresa"); return; }
    const e = r.d.empresa;
    setEmpresa(e); setPermisos(r.d.permisos ?? []);
    setEdicion({ nombre_fantasia: e.nombre_fantasia ?? "", direccion_fiscal: e.direccion_fiscal ?? "", contacto_nombre: e.contacto_nombre ?? "",
      contacto_telefono: e.contacto_telefono ?? "", contacto_email: e.contacto_email ?? "", politica_aceptacion: e.politica_aceptacion ?? "ambos" });
  }, []);
  useEffect(() => {
    let vivo = true;
    api(`/api/empresas/${id}`).then((r) => { if (vivo) aplicar(r); });
    return () => { vivo = false; };
  }, [id, aplicar]);

  const guardar = async () => {
    const { politica_aceptacion, ...datos } = edicion;
    const body = permisos.includes("configurar_politica") ? { ...datos, politica_aceptacion } : datos;
    const r = await api(`/api/empresas/${id}`, "PATCH", body);
    setMensaje(r.ok ? "Datos guardados." : r.d.error ?? "No se pudo guardar");
    if (r.ok) aplicar(r);
  };

  if (!empresa) return <p className="text-zinc-500">{mensaje ?? "Cargando…"}</p>;
  const est = ESTADOS[String(empresa.estado_verificacion)] ?? ESTADOS.pendiente;
  const puede = (p: string) => permisos.includes(p);
  const roles = pertenencia.roles;

  return (
    <div className="space-y-6">
      <div className={TARJETA}>
        <p className="text-2xl font-black">{empresa.razon_social}</p>
        <p className="text-zinc-500 text-sm">CUIT {empresa.cuit} · Tus roles: {roles.map((r) => ROLES[r] ?? r).join(", ")}</p>
        <span className={`inline-block border rounded-full px-3 py-1 text-xs font-black ${est.clase}`}>{est.texto}</span>
        {empresa.motivo_verificacion && <p className="text-zinc-400 text-sm">{empresa.motivo_verificacion}</p>}
        {empresa.estado_verificacion !== "aprobada" && (
          <p className="text-yellow-300 text-sm">Hasta que TILA apruebe la documentación, la empresa no puede operar transportes (aceptar, despachar ni conducir viajes de la empresa).</p>
        )}
        {roles.includes("chofer") && (
          <p className="text-zinc-400 text-sm">Como chofer de la empresa, los viajes de empresa se habilitan cuando TILA apruebe la empresa y su flota. Mientras tanto seguís trabajando como independiente desde tu panel, sin cambios.</p>
        )}
      </div>

      {mensaje && <div className="bg-zinc-900 border border-zinc-700 rounded-2xl px-4 py-3 text-sm text-zinc-300">{mensaje}</div>}

      {puede("editar_empresa") && (
        <div className={TARJETA}>
          <h2 className="text-xl font-black text-yellow-400">Datos</h2>
          {[["nombre_fantasia", "Nombre de fantasía"], ["direccion_fiscal", "Dirección fiscal"], ["contacto_nombre", "Responsable"],
            ["contacto_telefono", "Teléfono de contacto"], ["contacto_email", "Email de contacto"]].map(([k, l]) => (
            <input key={k} placeholder={l} value={edicion[k] ?? ""} onChange={(e) => setEdicion({ ...edicion, [k]: e.target.value })} className={CAMPO} />
          ))}
          {puede("configurar_politica") && (
            <label className="block text-zinc-400 text-sm">
              ¿Quién puede aceptar cargas para la empresa?
              <select value={edicion.politica_aceptacion} onChange={(e) => setEdicion({ ...edicion, politica_aceptacion: e.target.value })} className={`${CAMPO} mt-2`}>
                {POLITICAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          )}
          <button onClick={guardar} className="bg-yellow-400 hover:bg-yellow-500 text-black font-black px-6 py-3 rounded-2xl">Guardar</button>
        </div>
      )}

      {puede("gestionar_documentacion") && (
        <div className={TARJETA}>
          <h2 className="text-xl font-black text-yellow-400">Documentación</h2>
          <DocumentacionEmpresa empresaId={id} />
        </div>
      )}

      {puede("gestionar_miembros") && <Miembros empresaId={id} cuentaChofer={cuentaChofer} alCambiarPropio={alCambiar} />}
      {puede("gestionar_miembros") && <Invitaciones empresaId={id} esTitular={roles.includes("titular")} />}
    </div>
  );
}

// ── Miembros ─────────────────────────────────────────────────────────────────────────────────────────────────────────
type Miembro = { usuario_id: string; roles: string[]; estado: string; nombre: string | null; email: string | null; telefono: string | null; cuenta_chofer: boolean; chofer_aprobado: boolean; es_usted: boolean };

function Miembros({ empresaId, cuentaChofer, alCambiarPropio }: { empresaId: string; cuentaChofer: boolean; alCambiarPropio: () => Promise<void> }) {
  const [miembros, setMiembros] = useState<Miembro[]>([]);
  const [misRoles, setMisRoles] = useState<string[]>([]);
  const [mensaje, setMensaje] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    api(`/api/empresas/${empresaId}/miembros`).then((r) => {
      if (!vivo) return;
      if (r.ok) { setMiembros(r.d.miembros ?? []); setMisRoles(r.d.mis_roles ?? []); } else setMensaje(r.d.error ?? "No se pudieron cargar los miembros");
    });
    return () => { vivo = false; };
  }, [empresaId]);

  const editar = async (m: Miembro, body: Record<string, unknown>) => {
    const r = await api(`/api/empresas/${empresaId}/miembros/${m.usuario_id}`, "PATCH", body);
    setMensaje(r.ok ? "Cambios guardados." : r.d.error ?? "No se pudo guardar");
    if (r.ok) { setMiembros(r.d.miembros ?? []); if (m.es_usted) await alCambiarPropio(); }
  };
  const soyTitular = misRoles.includes("titular");

  return (
    <div className={TARJETA}>
      <h2 className="text-xl font-black text-yellow-400">Miembros</h2>
      {mensaje && <p className="text-sm text-zinc-300">{mensaje}</p>}
      {miembros.map((m) => (
        <FilaMiembro key={m.usuario_id} m={m} soyTitular={soyTitular} cuentaChoferPropia={cuentaChofer} alEditar={(b) => editar(m, b)} />
      ))}
    </div>
  );
}

function FilaMiembro({ m, soyTitular, cuentaChoferPropia, alEditar }: { m: Miembro; soyTitular: boolean; cuentaChoferPropia: boolean; alEditar: (b: Record<string, unknown>) => Promise<void> }) {
  const [roles, setRoles] = useState<string[]>(m.roles);
  const [confirmarBaja, setConfirmarBaja] = useState(false);
  const esTitular = m.roles.includes("titular");
  // Lo que la interfaz ofrece; el servidor vuelve a validar todo (jerarquía, cuenta de chofer, viajes en curso).
  const editable = soyTitular || (!esTitular && !m.roles.includes("administrador") && !m.es_usted);
  const opciones = ["administrador", "despachante", "chofer"].filter((r) => (r !== "administrador" || soyTitular) && (r !== "chofer" || (m.es_usted ? cuentaChoferPropia : m.cuenta_chofer)));
  const cambio = roles.slice().sort().join() !== m.roles.slice().sort().join();
  const alternar = (r: string) => setRoles(roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r]);

  return (
    <div className="border border-zinc-800 rounded-2xl p-4 space-y-2">
      <div className="flex justify-between gap-2 flex-wrap">
        <div>
          <p className="font-black">{m.nombre ?? "—"}{m.es_usted && <span className="text-zinc-500 text-xs"> (vos)</span>}</p>
          <p className="text-zinc-500 text-xs">{m.email ?? ""}{m.telefono ? ` · ${m.telefono}` : ""}</p>
          {m.roles.includes("chofer") && !m.chofer_aprobado && <p className="text-yellow-300 text-xs">Su cuenta de chofer todavía no está aprobada por TILA.</p>}
        </div>
        <span className={`text-xs font-black ${m.estado === "activo" ? "text-green-400" : "text-red-400"}`}>{m.estado}</span>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {esTitular && <span className="text-yellow-400 font-black">Titular</span>}
        {editable ? opciones.map((r) => (
          <label key={r} className="flex items-center gap-1 text-zinc-300">
            <input type="checkbox" checked={roles.includes(r)} onChange={() => alternar(r)} className="accent-yellow-400" /> {ROLES[r]}
          </label>
        )) : m.roles.filter((r) => r !== "titular").map((r) => <span key={r} className="text-zinc-300">{ROLES[r] ?? r}</span>)}
      </div>
      {editable && (
        <div className="flex flex-wrap gap-3 text-sm">
          {cambio && <button onClick={() => alEditar({ roles })} className="bg-yellow-400 text-black font-black px-3 py-1 rounded-xl">Guardar roles</button>}
          {!esTitular && !m.es_usted && m.estado === "activo" && <button onClick={() => alEditar({ estado: "suspendido" })} className="text-yellow-300 hover:underline">Suspender</button>}
          {!esTitular && !m.es_usted && m.estado === "suspendido" && <button onClick={() => alEditar({ estado: "activo" })} className="text-green-400 hover:underline">Reactivar</button>}
          {!esTitular && !m.es_usted && (confirmarBaja
            ? <button onClick={() => alEditar({ estado: "desvinculado" })} className="text-red-400 font-black hover:underline">Confirmar desvinculación</button>
            : <button onClick={() => setConfirmarBaja(true)} className="text-red-400 hover:underline">Desvincular</button>)}
        </div>
      )}
    </div>
  );
}

// ── Invitaciones ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Invitacion = { id: string; email: string | null; dni: string | null; roles: string[]; estado: string; expira_at: string };

function Invitaciones({ empresaId, esTitular }: { empresaId: string; esTitular: boolean }) {
  const [lista, setLista] = useState<Invitacion[]>([]);
  const [email, setEmail] = useState("");
  const [dni, setDni] = useState("");
  const [roles, setRoles] = useState<string[]>(["chofer"]);
  const [enlace, setEnlace] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let vivo = true;
    api(`/api/empresas/${empresaId}/invitaciones`).then((r) => { if (vivo && r.ok) setLista(r.d.invitaciones ?? []); });
    return () => { vivo = false; };
  }, [empresaId, version]);

  const invitar = async () => {
    setMensaje(null); setEnlace(null);
    const r = await api(`/api/empresas/${empresaId}/invitaciones`, "POST", { ...(email.trim() ? { email } : {}), ...(dni.trim() ? { dni } : {}), roles });
    if (!r.ok) { setMensaje(r.d.error ?? "No se pudo crear la invitación"); return; }
    // El token va en el fragmento (#): no viaja al servidor ni queda en registros de acceso.
    setEnlace(`${window.location.origin}/empresa/invitacion#t=${r.d.token}`);
    setEmail(""); setDni(""); setVersion((v) => v + 1);
  };
  const revocar = async (inv: Invitacion) => {
    const r = await api(`/api/empresas/${empresaId}/invitaciones/${inv.id}`, "DELETE");
    if (r.ok) setLista(r.d.invitaciones ?? []); else setMensaje(r.d.error ?? "No se pudo revocar");
  };
  const alternar = (r: string) => setRoles(roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r]);

  return (
    <div className={TARJETA}>
      <h2 className="text-xl font-black text-yellow-400">Invitar choferes y personal</h2>
      <p className="text-zinc-500 text-xs">Los choferes necesitan su cuenta de chofer de TILA (con el mismo email o DNI). La invitación vence a los 7 días.</p>
      <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={CAMPO} />
      <input inputMode="numeric" placeholder="o DNI" value={dni} onChange={(e) => setDni(e.target.value)} className={CAMPO} />
      <div className="flex flex-wrap gap-3 text-sm">
        {["chofer", "despachante", ...(esTitular ? ["administrador"] : [])].map((r) => (
          <label key={r} className="flex items-center gap-1 text-zinc-300">
            <input type="checkbox" checked={roles.includes(r)} onChange={() => alternar(r)} className="accent-yellow-400" /> {ROLES[r]}
          </label>
        ))}
      </div>
      <button onClick={invitar} disabled={!roles.length || (!email.trim() && !dni.trim())} className="bg-yellow-400 hover:bg-yellow-500 text-black font-black px-6 py-3 rounded-2xl disabled:bg-zinc-700 disabled:text-zinc-400">Crear invitación</button>
      {mensaje && <p className="text-sm text-red-300">{mensaje}</p>}
      {enlace && (
        <div className="border border-yellow-400 rounded-2xl p-4 space-y-2 text-sm">
          <p className="text-zinc-300">Compartí este enlace con la persona invitada. <b>Solo se muestra esta vez.</b></p>
          <p className="break-all text-yellow-400">{enlace}</p>
          <div className="flex gap-4">
            <button onClick={() => navigator.clipboard?.writeText(enlace)} className="text-zinc-300 hover:underline">Copiar</button>
            <a href={`https://wa.me/?text=${encodeURIComponent(`Te invito a sumarte a la empresa en TILA: ${enlace}`)}`} target="_blank" rel="noreferrer" className="text-green-400 hover:underline">Enviar por WhatsApp</a>
          </div>
        </div>
      )}
      {lista.length > 0 && (
        <div className="space-y-2 pt-2">
          {lista.map((i) => (
            <div key={i.id} className="flex justify-between gap-2 border border-zinc-800 rounded-xl px-3 py-2 text-sm">
              <span className="text-zinc-300">{i.email ?? `DNI ${i.dni}`} · {i.roles.map((r) => ROLES[r] ?? r).join(", ")}</span>
              <span className="text-zinc-500">{i.estado}{i.estado === "pendiente" && <button onClick={() => revocar(i)} className="ml-3 text-red-400 hover:underline">Revocar</button>}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
