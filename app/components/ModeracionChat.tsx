"use client";

import { useEffect, useState } from "react";

/**
 * Moderación del chat del viaje (política de contenido generado por usuarios de Google Play):
 * denunciar al otro participante o un mensaje puntual, y bloquear / desbloquear. Solo para cliente y transportista
 * en el chat "viaje" (el soporte de TILA no se bloquea). Habla con /api/chat/reportes y /api/chat/bloqueos (sesión firmada).
 */
export interface DenunciaPedida { mensajeId: string | null }

const MOTIVOS: { valor: string; texto: string }[] = [
  { valor: "acoso_o_amenazas", texto: "Acoso o amenazas" },
  { valor: "lenguaje_ofensivo", texto: "Lenguaje ofensivo o insultos" },
  { valor: "contenido_sexual", texto: "Contenido sexual" },
  { valor: "discriminacion", texto: "Discriminación u odio" },
  { valor: "spam_o_fraude", texto: "Spam, estafa o pedido de pago por fuera de TILA" },
  { valor: "otro", texto: "Otro motivo" },
];

interface Props {
  viajeId: string | number;
  denuncia: DenunciaPedida | null;
  setDenuncia: (d: DenunciaPedida | null) => void;
  onBloqueoCambio?: (bloqueado: boolean) => void;
}

export default function ModeracionChat({ viajeId, denuncia, setDenuncia, onBloqueoCambio }: Props) {
  const [estado, setEstado] = useState<{ bloqueado_por_mi: boolean; me_bloqueo: boolean } | null>(null);
  const [motivo, setMotivo] = useState("");
  const [detalle, setDetalle] = useState("");
  const [bloquearTambien, setBloquearTambien] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    fetch(`/api/chat/bloqueos?viaje_id=${encodeURIComponent(String(viajeId))}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!vigente || !j) return;
        setEstado({ bloqueado_por_mi: !!j.bloqueado_por_mi, me_bloqueo: !!j.me_bloqueo });
        onBloqueoCambio?.(!!j.bloqueado_por_mi || !!j.me_bloqueo);
      })
      .catch(() => {});
    return () => { vigente = false; };
  }, [viajeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const cambiarBloqueo = async (bloquear: boolean) => {
    if (bloquear && !window.confirm("¿Bloquear a este usuario? No va a poder escribirte por este chat y vas a dejar de ver sus mensajes. El viaje sigue: para coordinarlo usá Soporte TILA.")) return;
    setEnviando(true);
    try {
      const r = await fetch("/api/chat/bloqueos", {
        method: bloquear ? "POST" : "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ viaje_id: viajeId }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setAviso(j.error ?? "No se pudo completar la acción."); return; }
      const nuevo = { bloqueado_por_mi: bloquear, me_bloqueo: estado?.me_bloqueo ?? false };
      setEstado(nuevo);
      onBloqueoCambio?.(nuevo.bloqueado_por_mi || nuevo.me_bloqueo);
      setAviso(bloquear ? "Usuario bloqueado." : "Usuario desbloqueado.");
    } finally { setEnviando(false); }
  };

  const enviarDenuncia = async () => {
    if (!denuncia || !motivo) return;
    setEnviando(true);
    try {
      const r = await fetch("/api/chat/reportes", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ viaje_id: viajeId, mensaje_id: denuncia.mensajeId, motivo, detalle, bloquear: bloquearTambien }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setAviso(j.error ?? "No se pudo enviar la denuncia."); return; }
      if (j.bloqueado_por_mi) {
        setEstado((e) => ({ bloqueado_por_mi: true, me_bloqueo: e?.me_bloqueo ?? false }));
        onBloqueoCambio?.(true);
      }
      setAviso("Denuncia enviada. El equipo de TILA la revisa y toma las medidas que correspondan.");
      setDenuncia(null); setMotivo(""); setDetalle(""); setBloquearTambien(false);
    } finally { setEnviando(false); }
  };

  return (
    <>
      <div className="flex-shrink-0 flex items-center justify-end gap-2 px-3 py-1.5 border-b border-zinc-800 text-[11px]">
        <button type="button" onClick={() => setDenuncia({ mensajeId: null })} className="text-zinc-400 hover:text-red-400 font-bold">
          ⚑ Denunciar usuario
        </button>
        {estado && (
          <button type="button" disabled={enviando} onClick={() => cambiarBloqueo(!estado.bloqueado_por_mi)}
            className="text-zinc-400 hover:text-red-400 font-bold disabled:opacity-50">
            {estado.bloqueado_por_mi ? "Desbloquear" : "🚫 Bloquear"}
          </button>
        )}
      </div>

      {estado && (estado.bloqueado_por_mi || estado.me_bloqueo) && (
        <p className="flex-shrink-0 px-3 py-2 bg-red-950/60 text-red-300 text-[11px] leading-snug">
          {estado.bloqueado_por_mi ? "Bloqueaste a este usuario: no ves sus mensajes y no puede escribirte." : "No podés escribir en este chat."}
          {" "}Para coordinar el viaje usá Soporte TILA.
        </p>
      )}

      {aviso && (
        <button type="button" onClick={() => setAviso(null)} className="flex-shrink-0 text-left px-3 py-2 bg-zinc-800 text-zinc-200 text-[11px]">
          {aviso} <span className="text-zinc-500">(cerrar)</span>
        </button>
      )}

      {denuncia && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-zinc-900 border border-zinc-700 rounded-2xl p-4 space-y-3">
            <p className="text-white font-black text-sm">{denuncia.mensajeId ? "Denunciar mensaje" : "Denunciar usuario"}</p>
            <select value={motivo} onChange={(e) => setMotivo(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-700 text-white rounded-xl px-3 py-2 text-sm">
              <option value="">Elegí un motivo…</option>
              {MOTIVOS.map((m) => <option key={m.valor} value={m.valor}>{m.texto}</option>)}
            </select>
            <textarea value={detalle} onChange={(e) => setDetalle(e.target.value.slice(0, 500))} rows={3}
              placeholder="Contanos qué pasó (opcional)"
              className="w-full bg-zinc-950 border border-zinc-700 text-white rounded-xl px-3 py-2 text-sm" />
            <label className="flex items-center gap-2 text-zinc-300 text-xs">
              <input type="checkbox" checked={bloquearTambien} onChange={(e) => setBloquearTambien(e.target.checked)} />
              Bloquear también a este usuario
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setDenuncia(null)} className="px-3 py-2 rounded-xl text-sm text-zinc-300">Cancelar</button>
              <button type="button" disabled={!motivo || enviando} onClick={enviarDenuncia}
                className="px-3 py-2 rounded-xl text-sm font-black bg-red-500 text-white disabled:opacity-50">
                Enviar denuncia
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
