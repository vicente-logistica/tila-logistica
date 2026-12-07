"use client";

import { useEffect, useState } from "react";
import { EMAIL_PRIVACIDAD } from "../../lib/eliminacion/textos";

interface Bloqueo { codigo: string; texto: string; cantidad?: number }
interface Solicitud {
  numero: string;
  estado: string;
  recibida_at: string;
  fecha_limite: string | null;
  plazo_vencido: boolean;
  bloqueos: Bloqueo[];
  ejecutada_at: string | null;
  puede_cancelar: boolean;
}

const ETIQUETA_ESTADO: Record<string, string> = {
  pendiente_verificacion: "Recibida — verificando tu identidad",
  confirmada: "Confirmada — en proceso",
  ejecutada: "Cuenta eliminada",
  cancelada: "Cancelada",
  rechazada: "Rechazada",
};

const formatoFecha = (ymd: string | null) => {
  if (!ymd) return "—";
  const [a, m, d] = ymd.split("-");
  return `${d}/${m}/${a}`;
};

/**
 * Formulario de /eliminar-cuenta. Con sesión firmada (cookie) usa /api/cuenta/eliminacion (pide la contraseña);
 * sin sesión usa /api/cuenta/eliminacion/web (email + contraseña). Nunca guarda la contraseña.
 */
export default function SolicitudEliminacionCuenta() {
  const [modo, setModo] = useState<"cargando" | "sesion" | "publico">("cargando");
  const [solicitud, setSolicitud] = useState<Solicitud | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sitioWeb, setSitioWeb] = useState(""); // campo trampa (oculto)
  const [confirmo, setConfirmo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    fetch("/api/cuenta/eliminacion", { cache: "no-store" })
      .then(async (r) => {
        if (!vigente) return;
        if (r.ok) {
          const d = await r.json();
          if (!vigente) return;
          setSolicitud(d.solicitud ?? null);
          setModo("sesion");
        } else {
          setModo("publico"); // sin sesión firmada: formulario público
        }
      })
      .catch(() => { if (vigente) setModo("publico"); });
    return () => { vigente = false; };
  }, []);

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setAviso(null);
    if (!confirmo) { setError("Tenés que confirmar que querés eliminar tu cuenta."); return; }
    setEnviando(true);
    try {
      const r = modo === "sesion"
        ? await fetch("/api/cuenta/eliminacion", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password, confirmo: true }),
          })
        : await fetch("/api/cuenta/eliminacion/web", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password, confirmo: true, sitio_web: sitioWeb }),
          });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? "No se pudo registrar la solicitud."); return; }
      setSolicitud(d.solicitud ?? null);
      setAviso(d.ya_existia ? "Ya tenías una solicitud en curso." : "Registramos tu solicitud.");
      setPassword("");
    } catch {
      setError(`Sin conexión. Probá de nuevo o escribí a ${EMAIL_PRIVACIDAD}.`);
    } finally {
      setEnviando(false);
    }
  };

  const cancelar = async () => {
    setError(null); setAviso(null); setEnviando(true);
    try {
      const r = await fetch("/api/cuenta/eliminacion", { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? "No se pudo cancelar."); return; }
      setSolicitud(d.solicitud ?? null);
      setAviso("Cancelaste la solicitud. Tu cuenta sigue activa.");
    } catch {
      setError("Sin conexión. Probá de nuevo.");
    } finally {
      setEnviando(false);
    }
  };

  if (modo === "cargando") {
    return <section className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 text-zinc-400">Cargando…</section>;
  }

  const abierta = solicitud && (solicitud.estado === "confirmada" || solicitud.estado === "pendiente_verificacion");

  return (
    <section className="bg-zinc-900 border border-red-900 rounded-3xl p-6 space-y-4">
      <h2 className="text-xl font-black text-white">Solicitar la eliminación</h2>

      {solicitud && (
        <div className="bg-black border border-zinc-800 rounded-2xl p-4 space-y-2 text-sm">
          <p><span className="text-zinc-400">Solicitud:</span> <strong className="text-white">{solicitud.numero}</strong></p>
          <p><span className="text-zinc-400">Estado:</span> <strong className="text-yellow-400">{ETIQUETA_ESTADO[solicitud.estado] ?? solicitud.estado}</strong></p>
          {abierta && <p><span className="text-zinc-400">Plazo máximo:</span> {formatoFecha(solicitud.fecha_limite)}</p>}
          {abierta && solicitud.bloqueos.length > 0 && (
            <div>
              <p className="text-zinc-400">Antes de completarla hay que resolver:</p>
              <ul className="list-disc pl-5 text-zinc-300">
                {solicitud.bloqueos.map((b) => <li key={b.codigo}>{b.texto}</li>)}
              </ul>
            </div>
          )}
          {solicitud.estado === "confirmada" && (
            <p className="text-zinc-400">Mientras tanto no podés publicar ni aceptar viajes nuevos.</p>
          )}
          {abierta && solicitud.puede_cancelar && modo === "sesion" && (
            <button type="button" onClick={cancelar} disabled={enviando}
              className="mt-2 bg-zinc-800 border border-zinc-600 text-white font-black px-4 py-2 rounded-xl disabled:opacity-50">
              Cancelar solicitud
            </button>
          )}
          {abierta && modo === "publico" && (
            <p className="text-zinc-400">Para cancelarla, ingresá a la app o escribí a {EMAIL_PRIVACIDAD}.</p>
          )}
        </div>
      )}

      {aviso && <p className="text-green-400 text-sm">{aviso}</p>}
      {error && <p className="text-red-400 text-sm" role="alert">{error}</p>}

      {!abierta && (
        <form onSubmit={enviar} className="space-y-3">
          {modo === "publico" && (
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="Email de tu cuenta" className="w-full bg-black border border-zinc-700 text-white p-3 rounded-xl" />
          )}
          <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="Contraseña de tu cuenta" className="w-full bg-black border border-zinc-700 text-white p-3 rounded-xl" />
          {/* Campo trampa anti-bots: invisible para personas y lectores de pantalla. */}
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            <label>No completar<input type="text" tabIndex={-1} autoComplete="off" value={sitioWeb} onChange={(e) => setSitioWeb(e.target.value)} /></label>
          </div>
          <label className="flex items-start gap-3 text-sm text-zinc-300">
            <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} className="mt-1" />
            <span>
              Confirmo que quiero eliminar mi cuenta de TILA. Entiendo que, una vez ejecutada, la eliminación es
              <strong className="text-white"> definitiva</strong> y que se conservarán solo los datos exigidos por ley.
            </span>
          </label>
          <button type="submit" disabled={enviando}
            className="w-full bg-red-700 hover:bg-red-600 text-white font-black py-3 rounded-2xl disabled:opacity-50">
            {enviando ? "Enviando…" : "Solicitar eliminación de cuenta"}
          </button>
        </form>
      )}
    </section>
  );
}
