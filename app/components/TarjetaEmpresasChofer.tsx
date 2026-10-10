"use client";

import Link from "next/link";
import { useModuloEmpresas, useMisEmpresas } from "../hooks/useMisEmpresas";

/**
 * Tarjeta del chofer en /panel-chofer. Con el módulo de transportistas apagado no renderiza nada (el panel queda igual
 * que siempre). Con el módulo activo muestra las empresas transportistas a las que pertenece (con sus roles) o la
 * opción de registrar la suya. No cambia nada del trabajo como chofer independiente.
 */
const ROLES: Record<string, string> = { titular: "Titular", administrador: "Administrador", despachante: "Despachante", chofer: "Chofer" };
const ETIQUETA: Record<string, string> = { pendiente: "En verificación", aprobada: "Verificada", rechazada: "Rechazada", suspendida: "Suspendida" };

export default function TarjetaEmpresasChofer() {
  const modulo = useModuloEmpresas();
  const { empresas, estado } = useMisEmpresas(modulo.transportista);
  if (!modulo.transportista || estado !== "ok") return null;
  const transportistas = empresas.filter((e) => e.tipo === "transportista");
  return (
    <Link href="/empresa" className="block bg-zinc-900 border border-zinc-800 hover:border-yellow-400 rounded-2xl p-4 mt-5 transition text-left">
      {transportistas.length ? (
        <div className="space-y-1">
          <p className="text-zinc-500 text-xs font-black tracking-widest">MIS EMPRESAS</p>
          {transportistas.map((e) => (
            <p key={e.empresa_id} className="text-sm text-white">
              <span className="font-black">{e.razon_social}</span>
              <span className="text-zinc-400"> · {e.roles.map((r) => ROLES[r] ?? r).join(", ")} · {ETIQUETA[e.estado_verificacion] ?? e.estado_verificacion}</span>
            </p>
          ))}
          <p className="text-yellow-400 text-xs font-black pt-1">Gestionar →</p>
        </div>
      ) : (
        <p className="text-zinc-400 text-sm">¿Tenés una empresa de transporte? <span className="text-yellow-400 font-black">Registrala →</span></p>
      )}
    </Link>
  );
}
