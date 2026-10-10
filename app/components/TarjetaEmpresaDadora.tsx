"use client";

import Link from "next/link";
import { useModuloEmpresas, useMisEmpresas } from "../hooks/useMisEmpresas";

/**
 * Tarjeta del dador en /panel-cliente. Con el módulo de empresas apagado no renderiza nada (el panel queda igual que
 * siempre). Con el módulo activo muestra la empresa dadora del usuario y su estado de verificación, o la invitación a
 * registrarla si es una cuenta particular.
 */
const ETIQUETA: Record<string, string> = { pendiente: "En verificación", aprobada: "Verificada", rechazada: "Rechazada", suspendida: "Suspendida" };

export default function TarjetaEmpresaDadora() {
  const modulo = useModuloEmpresas();
  const { empresas, estado } = useMisEmpresas(modulo.dadora);
  if (!modulo.dadora || estado === "cargando" || estado === "apagado" || estado === "error" || estado === "cuenta_suspendida") return null;
  const dadora = empresas.find((e) => e.tipo === "dadora");
  if (estado === "sin_sesion") {
    return <p className="text-zinc-500 text-xs mb-5">Para gestionar tu empresa, cerrá sesión y volvé a ingresar.</p>;
  }
  return (
    <Link href="/mi-empresa" className="block bg-zinc-900 border border-zinc-800 hover:border-yellow-400 rounded-2xl p-4 mb-5 transition">
      {dadora ? (
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-zinc-500 text-xs font-black tracking-widest">EMPRESA</p>
            <p className="font-black text-white">{dadora.razon_social}</p>
          </div>
          <span className="text-xs font-black text-yellow-400">{ETIQUETA[dadora.estado_verificacion] ?? dadora.estado_verificacion} →</span>
        </div>
      ) : (
        <p className="text-zinc-400 text-sm">¿Publicás cargas como empresa? <span className="text-yellow-400 font-black">Registrá tu empresa →</span></p>
      )}
    </Link>
  );
}
