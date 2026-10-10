"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Panel admin → Empresas: verificación de empresas (dadoras ahora; transportistas en la fase 4).
 * Usa /api/admin/empresas/* con la sesión firmada; el servidor exige rol admin en la base. Si el módulo de empresas
 * está apagado, las rutas responden 404 y acá se muestra "no disponible".
 */
type Empresa = { id: string; tipo: string; cuit: string; razon_social: string; nombre_fantasia: string | null; estado_verificacion: string; motivo_verificacion: string | null; created_at: string };
type Documento = { id: string; tipo: string; nombre: string; vencimiento: string | null; estado_validacion: string; motivo_rechazo: string | null; url: string | null };
type Detalle = {
  empresa: Empresa & Record<string, unknown>;
  miembros: { usuario_id: string; roles: string[]; estado: string; usuario: { nombre: string; email: string; telefono: string | null } | null }[];
  depositos: { id: string; nombre: string; direccion: string; activo: boolean }[];
  documentos: Documento[];
  documentos_obligatorios: string[];
};

async function api(url: string, metodo = "GET", body?: unknown) {
  const r = await fetch(url, { method: metodo, cache: "no-store", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) };
}

const COLOR: Record<string, string> = { pendiente: "text-yellow-400", aprobada: "text-green-400", rechazada: "text-red-400", suspendida: "text-red-400" };

export default function ModuloEmpresas() {
  const [filtro, setFiltro] = useState("pendiente");
  const [lista, setLista] = useState<Empresa[]>([]);
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const [motivo, setMotivo] = useState("");
  const [mensaje, setMensaje] = useState<string | null>(null);

  const aplicarLista = useCallback((r: Awaited<ReturnType<typeof api>>) => {
    if (r.status === 404) { setMensaje("El módulo de empresas no está habilitado."); setLista([]); return; }
    if (!r.ok) { setMensaje(r.d.error ?? "No se pudo cargar"); return; }
    setMensaje(null); setLista(r.d.empresas ?? []);
  }, []);
  const urlLista = `/api/admin/empresas${filtro ? `?estado=${filtro}` : ""}`;
  const cargarLista = useCallback(async () => aplicarLista(await api(urlLista)), [urlLista, aplicarLista]);
  useEffect(() => {
    let vivo = true;
    api(urlLista).then((r) => { if (vivo) aplicarLista(r); });
    return () => { vivo = false; };
  }, [urlLista, aplicarLista]);

  const abrir = async (id: string) => {
    const r = await api(`/api/admin/empresas/${id}`);
    if (r.ok) { setDetalle(r.d as Detalle); setMotivo(""); } else setMensaje(r.d.error ?? "No se pudo abrir");
  };
  const accion = async (a: string) => {
    if (!detalle) return;
    const r = await api(`/api/admin/empresas/${detalle.empresa.id}/verificacion`, "PATCH", { accion: a, ...(motivo.trim() ? { motivo: motivo.trim() } : {}) });
    setMensaje(r.ok ? `Empresa: ${r.d.empresa?.estado_verificacion}` : r.d.error ?? "No se pudo aplicar");
    if (r.ok) { await abrir(detalle.empresa.id); await cargarLista(); }
  };
  const validarDoc = async (tipo: string, estado: "aprobado" | "rechazado") => {
    if (!detalle) return;
    const r = await api(`/api/admin/empresas/${detalle.empresa.id}/documentacion`, "PATCH", { tipo, estado, ...(estado === "rechazado" ? { motivo: motivo.trim() } : {}) });
    setMensaje(r.ok ? `Documento ${estado}` : r.d.error ?? "No se pudo validar");
    if (r.ok) await abrir(detalle.empresa.id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {["pendiente", "aprobada", "rechazada", "suspendida", ""].map((e) => (
          <button key={e || "todas"} type="button" onClick={() => { setFiltro(e); setDetalle(null); }}
            className={`px-3 py-2 rounded-xl text-sm font-black border ${filtro === e ? "border-yellow-400 text-white" : "border-zinc-700 text-zinc-400"}`}>{e || "todas"}</button>
        ))}
      </div>
      {mensaje && <p className="text-zinc-300 text-sm">{mensaje}</p>}

      {!detalle ? (
        <div className="space-y-2">
          {lista.length === 0 && <p className="text-zinc-500 text-sm">Sin empresas en este estado.</p>}
          {lista.map((e) => (
            <button key={e.id} type="button" onClick={() => abrir(e.id)} className="w-full text-left bg-black border border-zinc-800 hover:border-yellow-400 rounded-2xl p-4">
              <p className="font-black">{e.razon_social} <span className="text-zinc-500 text-xs">({e.tipo})</span></p>
              <p className="text-zinc-500 text-xs">CUIT {e.cuit} · <span className={COLOR[e.estado_verificacion]}>{e.estado_verificacion}</span></p>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <button type="button" onClick={() => setDetalle(null)} className="text-zinc-400 text-sm hover:text-yellow-400">← Volver a la lista</button>
          <div className="bg-black border border-zinc-800 rounded-2xl p-4 space-y-1 text-sm">
            <p className="text-xl font-black">{detalle.empresa.razon_social}</p>
            <p className="text-zinc-400">CUIT {detalle.empresa.cuit} · {detalle.empresa.tipo} · <span className={COLOR[detalle.empresa.estado_verificacion]}>{detalle.empresa.estado_verificacion}</span></p>
            <p className="text-zinc-400">Dirección fiscal: {String(detalle.empresa.direccion_fiscal ?? "—")}</p>
            <p className="text-zinc-400">Contacto: {String(detalle.empresa.contacto_nombre ?? "—")} · {String(detalle.empresa.contacto_telefono ?? "")} · {String(detalle.empresa.contacto_email ?? "")}</p>
            {detalle.empresa.motivo_verificacion && <p className="text-zinc-500">Motivo: {detalle.empresa.motivo_verificacion}</p>}
          </div>
          <div className="bg-black border border-zinc-800 rounded-2xl p-4 text-sm space-y-1">
            <p className="font-black text-yellow-400">Miembros</p>
            {detalle.miembros.map((m) => <p key={m.usuario_id} className="text-zinc-300">{m.usuario?.nombre ?? m.usuario_id} · {m.usuario?.email ?? ""} · {m.roles.join(", ")} · {m.estado}</p>)}
            <p className="font-black text-yellow-400 pt-2">Depósitos</p>
            {detalle.depositos.map((d) => <p key={d.id} className="text-zinc-300">{d.nombre} — {d.direccion}{d.activo ? "" : " (inactivo)"}</p>)}
          </div>
          <div className="bg-black border border-zinc-800 rounded-2xl p-4 text-sm space-y-2">
            <p className="font-black text-yellow-400">Documentación (obligatoria: {detalle.documentos_obligatorios.join(", ") || "—"})</p>
            {detalle.documentos.length === 0 && <p className="text-zinc-500">Sin documentos cargados.</p>}
            {detalle.documentos.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center gap-2 border border-zinc-800 rounded-xl p-2">
                <span className="font-black">{d.nombre}</span>
                <span className="text-zinc-400">{d.estado_validacion}{d.vencimiento ? ` · vence ${d.vencimiento}` : ""}</span>
                {d.url && <a href={d.url} target="_blank" rel="noreferrer" className="text-yellow-400 hover:underline">Ver</a>}
                <button type="button" onClick={() => validarDoc(d.tipo, "aprobado")} className="text-green-400 hover:underline">Aprobar</button>
                <button type="button" onClick={() => validarDoc(d.tipo, "rechazado")} className="text-red-400 hover:underline">Rechazar</button>
              </div>
            ))}
          </div>
          <input placeholder="Motivo (obligatorio para rechazar o suspender)" value={motivo} onChange={(e) => setMotivo(e.target.value)}
            className="w-full bg-black border border-zinc-700 text-white p-3 rounded-xl outline-none focus:border-yellow-400" />
          <div className="flex flex-wrap gap-2">
            {[["aprobar", "bg-green-500 text-black"], ["rechazar", "bg-red-800 text-white"], ["suspender", "bg-red-950 border border-red-500 text-red-300"], ["reactivar", "bg-zinc-800 text-white"]].map(([a, c]) => (
              <button key={a} type="button" onClick={() => accion(a)} className={`px-4 py-2 rounded-xl font-black text-sm ${c}`}>{a}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
