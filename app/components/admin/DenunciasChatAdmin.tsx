"use client";

import { useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */

const MOTIVO: Record<string, string> = {
  acoso_o_amenazas: "Acoso o amenazas",
  lenguaje_ofensivo: "Lenguaje ofensivo",
  contenido_sexual: "Contenido sexual",
  discriminacion: "Discriminación u odio",
  spam_o_fraude: "Spam o fraude",
  otro: "Otro",
};
const ESTADO: Record<string, string> = {
  pendiente: "PENDIENTE",
  resuelto_sin_accion: "RESUELTA · SIN ACCIÓN",
  resuelto_con_accion: "RESUELTA · CON ACCIÓN",
};
const fecha = (v: string | null | undefined) => {
  if (!v) return "—";
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? v : t.toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
};

/** Módulo "Denuncias del chat" del panel admin (moderación de contenido generado por usuarios). */
export default function DenunciasChatAdmin() {
  const [filtro, setFiltro] = useState<"pendiente" | "todos">("pendiente");
  const [datos, setDatos] = useState<{ pendientes: number; reportes: any[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [notas, setNotas] = useState<Record<string, string>>({});
  const [ocupado, setOcupado] = useState<number | null>(null);

  useEffect(() => {
    let vigente = true;
    fetch(`/api/admin/reportes-contenido?estado=${filtro}`, { cache: "no-store" })
      .then(async (r) => ({ ok: r.ok, d: await r.json().catch(() => ({})) }))
      .then(({ ok, d }) => {
        if (!vigente) return;
        if (!ok) { setError(d.error ?? "No se pudieron cargar las denuncias."); return; }
        setError(null);
        setDatos({ pendientes: d.pendientes ?? 0, reportes: d.reportes ?? [] });
      })
      .catch(() => { if (vigente) setError("No se pudieron cargar las denuncias."); });
    return () => { vigente = false; };
  }, [filtro, recarga]);

  const resolver = async (id: number, estado: "resuelto_sin_accion" | "resuelto_con_accion") => {
    const resolucion = (notas[id] ?? "").trim();
    if (!resolucion) { setError("Escribí qué se resolvió antes de cerrar la denuncia."); return; }
    setOcupado(id);
    try {
      const r = await fetch(`/api/admin/reportes-contenido/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estado, resolucion }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? "No se pudo resolver la denuncia."); return; }
      setRecarga((n) => n + 1);
    } finally { setOcupado(null); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm">
        <button type="button" onClick={() => setFiltro("pendiente")}
          className={`px-3 py-2 rounded-xl font-black ${filtro === "pendiente" ? "bg-red-500 text-white" : "bg-zinc-800 text-zinc-300"}`}>
          Pendientes {datos ? `(${datos.pendientes})` : ""}
        </button>
        <button type="button" onClick={() => setFiltro("todos")}
          className={`px-3 py-2 rounded-xl font-black ${filtro === "todos" ? "bg-red-500 text-white" : "bg-zinc-800 text-zinc-300"}`}>
          Todas
        </button>
      </div>
      {error && <p className="text-red-400 text-sm">{error}</p>}
      {datos && datos.reportes.length === 0 && <p className="text-zinc-500 text-sm">No hay denuncias {filtro === "pendiente" ? "pendientes" : ""}.</p>}
      {datos?.reportes.map((r) => (
        <article key={r.id} className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-200 text-[11px] font-black">#{r.id} · {ESTADO[r.estado] ?? r.estado}</span>
            <span className="text-red-300 font-bold">{MOTIVO[r.motivo] ?? r.motivo}</span>
            <span className="text-zinc-500 text-xs">{fecha(r.created_at)} · viaje #{r.viaje_id ?? "—"}</span>
          </div>
          <p className="text-zinc-300">
            <b>Denunciante:</b> {r.denunciante?.nombre ?? r.denunciante_id} ({r.denunciante?.rol ?? "?"}) ·{" "}
            <b>Denunciado:</b> {r.denunciado?.nombre ?? r.denunciado_id} ({r.denunciado?.rol ?? "?"}
            {r.denunciado?.estado ? `, cuenta ${r.denunciado.estado}` : ""})
          </p>
          {r.mensaje_texto && <blockquote className="border-l-2 border-red-400 pl-3 text-zinc-200 whitespace-pre-wrap break-words">{r.mensaje_texto}</blockquote>}
          {r.detalle && <p className="text-zinc-400"><b>Detalle:</b> {r.detalle}</p>}
          {r.estado === "pendiente" ? (
            <div className="space-y-2">
              <textarea rows={2} value={notas[r.id] ?? ""} onChange={(e) => setNotas((n) => ({ ...n, [r.id]: e.target.value.slice(0, 500) }))}
                placeholder="Resolución: advertencia, suspensión o bloqueo de la cuenta, sin infracción…"
                className="w-full bg-zinc-900 border border-zinc-700 text-white rounded-xl px-3 py-2 text-sm" />
              <div className="flex gap-2">
                <button type="button" disabled={ocupado === r.id} onClick={() => resolver(r.id, "resuelto_con_accion")}
                  className="px-3 py-2 rounded-xl font-black bg-red-500 text-white disabled:opacity-50">Resolver con acción</button>
                <button type="button" disabled={ocupado === r.id} onClick={() => resolver(r.id, "resuelto_sin_accion")}
                  className="px-3 py-2 rounded-xl font-black bg-zinc-700 text-white disabled:opacity-50">Sin infracción</button>
              </div>
            </div>
          ) : (
            <p className="text-zinc-400"><b>Resolución:</b> {r.resolucion} · {fecha(r.resuelto_at)}</p>
          )}
        </article>
      ))}
    </div>
  );
}
