"use client";

import { useEffect, useState } from "react";
import { useModuloEmpresas, useMisEmpresas } from "../hooks/useMisEmpresas";

/**
 * En /publicar: "Publicar como" (empresa dadora o particular) y elección de un depósito como origen.
 * Solo aparece si el usuario pertenece a una empresa dadora con permiso de publicar; si no, no renderiza nada y la
 * publicación es exactamente la de siempre. La empresa elegida la vuelve a validar el servidor (sesión firmada).
 */
type Deposito = { id: string; nombre: string; direccion: string };

export default function SelectorEmpresaPublicacion({ alCambiarEmpresa, alElegirDeposito }: {
  alCambiarEmpresa: (empresaId: string | null) => void;
  alElegirDeposito: (direccion: string) => void;
}) {
  const modulo = useModuloEmpresas();
  const { empresas } = useMisEmpresas(modulo.dadora);
  const dadoras = empresas.filter((e) => e.tipo === "dadora" && e.permisos.includes("publicar_cargas"));
  const [elegida, setElegida] = useState<string>("");
  const [depositosPorEmpresa, setDepositosPorEmpresa] = useState<Record<string, Deposito[]>>({});

  // Por defecto, la primera empresa con permiso (quien registró una empresa publica como empresa).
  const efectiva = elegida || dadoras[0]?.empresa_id || "";
  const empresaId = efectiva && efectiva !== "particular" ? efectiva : null;

  useEffect(() => { alCambiarEmpresa(empresaId); }, [empresaId, alCambiarEmpresa]);

  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    fetch(`/api/empresas/${empresaId}/depositos`, { cache: "no-store", credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (vivo) setDepositosPorEmpresa((p) => ({ ...p, [empresaId]: Array.isArray(d?.depositos) ? d.depositos : [] })); })
      .catch(() => {});
    return () => { vivo = false; };
  }, [empresaId]);

  if (!dadoras.length) return null;
  const depositos = empresaId ? depositosPorEmpresa[empresaId] ?? [] : [];
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3">
      <h2 className="text-xl font-black text-yellow-400">🏢 Publicar como</h2>
      <select value={efectiva} onChange={(e) => setElegida(e.target.value)}
        className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none">
        {dadoras.map((d) => <option key={d.empresa_id} value={d.empresa_id}>{d.razon_social}</option>)}
        <option value="particular">Particular (a mi nombre)</option>
      </select>
      {depositos.length > 0 && (
        <select defaultValue="" onChange={(e) => { const d = depositos.find((x) => x.id === e.target.value); if (d) alElegirDeposito(d.direccion); }}
          className="w-full bg-black border border-zinc-700 text-white p-4 rounded-xl focus:border-yellow-400 outline-none">
          <option value="" disabled>Retirar desde un depósito de la empresa…</option>
          {depositos.map((d) => <option key={d.id} value={d.id}>{d.nombre} — {d.direccion}</option>)}
        </select>
      )}
    </div>
  );
}
