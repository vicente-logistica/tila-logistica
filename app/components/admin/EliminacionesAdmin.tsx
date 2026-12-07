"use client";

import { useCallback, useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ETIQUETA_ESTADO: Record<string, string> = {
  pendiente_verificacion: "PENDIENTE DE VERIFICACIÓN",
  confirmada: "CONFIRMADA",
  ejecutada: "EJECUTADA",
  cancelada: "CANCELADA",
  rechazada: "RECHAZADA",
};
const COLOR_ESTADO: Record<string, string> = {
  pendiente_verificacion: "bg-yellow-600 text-black",
  confirmada: "bg-orange-600 text-white",
  ejecutada: "bg-zinc-600 text-white",
  cancelada: "bg-zinc-800 text-zinc-300",
  rechazada: "bg-red-900 text-white",
};
const CANAL: Record<string, string> = { app: "App", web: "Web", email_manual: "Email (manual)" };
const EXCEPCIONES = [
  ["obligacion_legal", "Obligación legal"],
  ["obligacion_economica", "Obligación económica"],
  ["obligacion_contractual", "Obligación contractual"],
  ["reclamo", "Reclamo"],
  ["otro", "Otro"],
];

const fecha = (v: string | null | undefined) => {
  if (!v) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { const [a, m, d] = v.split("-"); return `${d}/${m}/${a}`; }
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? v : t.toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
};

async function enviar(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

/**
 * Módulo "Eliminaciones" del panel admin. El servidor exige sesión firmada y rol admin en la base para todo.
 * La ejecución es IRREVERSIBLE: pide escribir ELIMINAR.
 */
export default function EliminacionesAdmin() {
  const [datos, setDatos] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [manual, setManual] = useState({ email: "", fecha_recepcion: "", verificada: false, nota: "" });

  const cargar = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/eliminaciones", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? "No se pudo cargar."); return; }
      setDatos(d);
    } catch { setError("Sin conexión."); }
  }, []);

  useEffect(() => {
    let vigente = true;
    fetch("/api/admin/eliminaciones", { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!vigente) return;
        if (!r.ok) setError(d.error ?? "No se pudo cargar.");
        else setDatos(d);
      })
      .catch(() => { if (vigente) setError("Sin conexión."); });
    return () => { vigente = false; };
  }, []);

  const ejecutarAccion = async (id: number, body: Record<string, unknown>) => {
    setOcupado(true); setMensaje(null); setError(null);
    const { ok, d } = await enviar(`/api/admin/eliminaciones/${id}`, body).catch(() => ({ ok: false, d: { error: "Sin conexión." } }));
    setOcupado(false);
    if (!ok) {
      const det = Array.isArray(d.bloqueos) && d.bloqueos.length ? ` ${d.bloqueos.map((b: any) => b.texto).join(" ")}` : "";
      setError(`${d.error ?? "La acción falló."}${det}`);
    } else {
      setMensaje("Acción registrada.");
    }
    await cargar();
  };

  const registrarManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setOcupado(true); setMensaje(null); setError(null);
    const { ok, d } = await enviar("/api/admin/eliminaciones", manual).catch(() => ({ ok: false, d: { error: "Sin conexión." } }));
    setOcupado(false);
    if (!ok) setError(d.error ?? "No se pudo registrar.");
    else { setMensaje(d.ya_existia ? "La cuenta ya tenía una solicitud abierta." : "Solicitud registrada."); setManual({ email: "", fecha_recepcion: "", verificada: false, nota: "" }); }
    await cargar();
  };

  const procesarVencimientos = async () => {
    setOcupado(true); setMensaje(null); setError(null);
    const { ok, d } = await enviar("/api/admin/eliminaciones/vencimientos", {}).catch(() => ({ ok: false, d: { error: "Sin conexión." } }));
    setOcupado(false);
    if (!ok) setError(d.error ?? "La purga falló.");
    else setMensaje(`Vencimientos: ${d.purga?.purgadas ?? 0} purgadas, ${d.purga?.revision_manual ?? 0} a revisión manual, ${d.purga?.suspendidas_por_reclamo ?? 0} suspendidas por reclamo.`);
    await cargar();
  };

  if (error && !datos) return <p className="text-red-400">{error}</p>;
  if (!datos) return <p className="text-zinc-400">Cargando…</p>;
  if (!datos.disponible) {
    return <p className="text-zinc-400">El módulo de eliminación todavía no está habilitado en la base (faltan las migraciones E1/E2). Las solicitudes por email se atienden en forma manual.</p>;
  }

  return (
    <div className="space-y-6">
      {mensaje && <p className="text-green-400 text-sm">{mensaje}</p>}
      {error && <p className="text-red-400 text-sm" role="alert">{error}</p>}

      <form onSubmit={registrarManual} className="bg-black border border-zinc-800 rounded-2xl p-4 space-y-2">
        <h3 className="font-black text-white">Registrar solicitud recibida por email</h3>
        <div className="grid md:grid-cols-2 gap-2">
          <input type="email" required value={manual.email} onChange={(e) => setManual({ ...manual, email: e.target.value })}
            placeholder="Email de la cuenta" className="bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-sm" />
          <input type="date" required value={manual.fecha_recepcion} onChange={(e) => setManual({ ...manual, fecha_recepcion: e.target.value })}
            className="bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-sm" />
        </div>
        <textarea value={manual.nota} onChange={(e) => setManual({ ...manual, nota: e.target.value })} maxLength={1000}
          placeholder="Cómo se verificó la identidad (obligatorio si se marca como verificada)"
          className="w-full bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-sm" />
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={manual.verificada} onChange={(e) => setManual({ ...manual, verificada: e.target.checked })} />
          Identidad ya verificada (la solicitud queda confirmada y la cuenta no podrá iniciar operaciones nuevas)
        </label>
        <button type="submit" disabled={ocupado} className="bg-yellow-400 text-black font-black px-4 py-2 rounded-xl text-sm disabled:opacity-50">Registrar</button>
      </form>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={procesarVencimientos} disabled={ocupado}
          className="bg-zinc-800 border border-zinc-600 text-white font-black px-4 py-2 rounded-xl text-sm disabled:opacity-50">
          Procesar vencimientos de retención
        </button>
        <button type="button" onClick={() => void cargar()} disabled={ocupado}
          className="bg-zinc-900 border border-zinc-700 text-zinc-300 font-black px-4 py-2 rounded-xl text-sm">Actualizar</button>
      </div>

      <div className="space-y-4">
        {datos.solicitudes.length === 0 && <p className="text-zinc-500">No hay solicitudes.</p>}
        {datos.solicitudes.map((s: any) => <TarjetaSolicitud key={s.id} s={s} ocupado={ocupado} onAccion={ejecutarAccion} />)}
      </div>

      <details className="bg-black border border-zinc-800 rounded-2xl p-4">
        <summary className="font-black text-white cursor-pointer">Política de retención y plazos</summary>
        <p className="text-zinc-400 text-sm mt-2">
          Plazo legal: {datos.config?.plazoDiasHabiles ?? "—"} días hábiles desde la recepción (Ley 25.326, art. 16).
          Se modifica en la tabla <code>configuracion_eliminacion</code> y <code>politica_retencion_datos</code>.
        </p>
        <table className="w-full text-xs mt-3">
          <thead><tr className="text-zinc-500 text-left"><th>Categoría</th><th>Acción</th><th>Plazo</th><th>Estado</th></tr></thead>
          <tbody>
            {datos.politica.map((p: any) => (
              <tr key={p.categoria} className="border-t border-zinc-800 text-zinc-300">
                <td className="py-1">{p.categoria}</td>
                <td>{p.accion}</td>
                <td>{p.plazo_meses ? `${p.plazo_meses} meses` : "—"}</td>
                <td className={p.estado_validacion === "definido" ? "text-green-400" : "text-yellow-400"}>
                  {p.estado_validacion === "definido" ? "definido" : "PROVISORIO (validación jurídica)"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function TarjetaSolicitud({ s, ocupado, onAccion }: { s: any; ocupado: boolean; onAccion: (id: number, b: Record<string, unknown>) => Promise<void> }) {
  const [texto, setTexto] = useState("");
  const [baseLegal, setBaseLegal] = useState("");
  const [codigo, setCodigo] = useState("obligacion_legal");
  const [confirmacion, setConfirmacion] = useState("");
  const abierta = s.estado === "pendiente_verificacion" || s.estado === "confirmada";
  const u = s.usuario ?? {};

  return (
    <div className="bg-black border border-zinc-800 rounded-2xl p-4 space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-white">{s.numero}</strong>
        <span className={`px-2 py-0.5 rounded-lg text-xs font-black ${COLOR_ESTADO[s.estado] ?? "bg-zinc-700"}`}>{ETIQUETA_ESTADO[s.estado] ?? s.estado}</span>
        <span className="text-zinc-500 text-xs">{CANAL[s.canal] ?? s.canal}</span>
        {s.plazo_vencido && <span className="px-2 py-0.5 rounded-lg text-xs font-black bg-red-700 text-white">PLAZO VENCIDO</span>}
        {s.reclamo_abierto && <span className="px-2 py-0.5 rounded-lg text-xs font-black bg-purple-700 text-white">RECLAMO ABIERTO</span>}
      </div>
      <p className="text-zinc-300">{u.nombre ?? "—"} · {u.email ?? "—"} · {u.rol ?? "—"}</p>
      <p className="text-zinc-500">Recibida: {fecha(s.recibida_at)} · Límite: {fecha(s.fecha_limite)}{s.ejecutada_at ? ` · Ejecutada: ${fecha(s.ejecutada_at)}` : ""}</p>
      {s.nota_verificacion && <p className="text-zinc-400">Verificación: {s.nota_verificacion}</p>}
      {s.conciliacion_confirmada && <p className="text-green-400">Conciliación económica confirmada.</p>}
      {s.reclamo_motivo && <p className="text-purple-300">Reclamo: {s.reclamo_motivo}</p>}
      {s.motivo_cierre && <p className="text-zinc-400">Cierre: {s.motivo_cierre}</p>}
      {abierta && s.bloqueos?.length > 0 && (
        <ul className="list-disc pl-5 text-orange-300">{s.bloqueos.map((b: any) => <li key={b.codigo}>{b.texto}{b.cantidad ? ` (${b.cantidad})` : ""}</li>)}</ul>
      )}
      {Array.isArray(s.excepciones) && s.excepciones.length > 0 && (
        <ul className="list-disc pl-5 text-zinc-400">{s.excepciones.map((x: any, i: number) => <li key={i}>{x.codigo}: {x.motivo}{x.base_legal ? ` — ${x.base_legal}` : ""}</li>)}</ul>
      )}
      {s.resumen_ejecucion && <p className="text-zinc-500 text-xs break-all">Resultado: {JSON.stringify(s.resumen_ejecucion)}</p>}
      {s.archivos_pendientes > 0 && <p className="text-red-400">Archivos pendientes de borrar: {s.archivos_pendientes}</p>}

      {(abierta || s.estado === "ejecutada") && (
        <div className="space-y-2 pt-2 border-t border-zinc-800">
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={1000}
            placeholder="Nota / motivo (verificación, conciliación, rechazo, reclamo o excepción)"
            className="w-full bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-sm" />
          <div className="flex flex-wrap gap-2">
            {s.estado === "pendiente_verificacion" && <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "verificar", nota: texto })}>Verificar identidad</Boton>}
            {abierta && !s.conciliacion_confirmada && <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "confirmar_conciliacion", nota: texto })}>Confirmar conciliación</Boton>}
            {s.estado === "confirmada" && <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "reevaluar" })}>Reevaluar bloqueos</Boton>}
            <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "marcar_reclamo", abierto: !s.reclamo_abierto, motivo: texto })}>
              {s.reclamo_abierto ? "Cerrar reclamo" : "Marcar reclamo abierto"}
            </Boton>
            {abierta && <Boton disabled={ocupado} rojo onClick={() => onAccion(s.id, { accion: "rechazar", motivo: texto })}>Rechazar</Boton>}
            {s.estado === "ejecutada" && s.archivos_pendientes > 0 && <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "reintentar_archivos" })}>Reintentar borrado de archivos</Boton>}
          </div>
          {s.estado === "confirmada" && (
            <>
              <div className="flex flex-wrap gap-2 items-center">
                <select value={codigo} onChange={(e) => setCodigo(e.target.value)} className="bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-xs">
                  {EXCEPCIONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <input value={baseLegal} onChange={(e) => setBaseLegal(e.target.value)} maxLength={300} placeholder="Fundamento (norma o contrato)"
                  className="flex-1 bg-zinc-900 border border-zinc-700 text-white p-2 rounded-xl text-xs" />
                <Boton disabled={ocupado} onClick={() => onAccion(s.id, { accion: "registrar_excepcion", codigo, motivo: texto, base_legal: baseLegal })}>Registrar excepción</Boton>
              </div>
              <div className="flex flex-wrap gap-2 items-center bg-red-950/40 border border-red-900 rounded-xl p-2">
                <span className="text-red-300 text-xs">Ejecutar es IRREVERSIBLE. Escribí ELIMINAR:</span>
                <input value={confirmacion} onChange={(e) => setConfirmacion(e.target.value)} className="bg-zinc-900 border border-red-800 text-white p-2 rounded-xl text-xs w-32" />
                <Boton disabled={ocupado || confirmacion !== "ELIMINAR"} rojo onClick={() => onAccion(s.id, { accion: "ejecutar", confirmacion })}>Ejecutar eliminación</Boton>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Boton({ children, onClick, disabled, rojo }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; rojo?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={`${rojo ? "bg-red-800 hover:bg-red-700" : "bg-zinc-800 hover:bg-zinc-700"} text-white font-black px-3 py-2 rounded-xl text-xs disabled:opacity-40`}>
      {children}
    </button>
  );
}
