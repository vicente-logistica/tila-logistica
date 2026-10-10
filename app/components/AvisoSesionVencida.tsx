"use client";

import { useEffect, useState } from "react";
import { EVENTO_SESION_VENCIDA } from "../lib/sesionVencida";
import { cerrarSesionEnServidor } from "../utils/salirApp";

/**
 * Banner que aparece cuando una lectura privada responde "sesión vencida" (sin cookie firmada, vencida o de otra cuenta).
 * "Ingresar de nuevo" borra la sesión local y la cookie y lleva a /login (también en la app Android: no cierra la app).
 */
export default function AvisoSesionVencida() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const mostrar = () => setVisible(true);
    window.addEventListener(EVENTO_SESION_VENCIDA, mostrar);
    return () => window.removeEventListener(EVENTO_SESION_VENCIDA, mostrar);
  }, []);
  if (!visible) return null;
  const reingresar = async () => {
    try { localStorage.removeItem("usuario"); } catch { /* sin almacenamiento */ }
    await cerrarSesionEnServidor();
    window.location.href = "/login";
  };
  return (
    <div role="alert" className="fixed top-0 inset-x-0 z-[1000] bg-yellow-400 text-black px-4 py-3 flex items-center justify-between gap-3 shadow-lg">
      <p className="font-black text-sm">Por seguridad, tu sesión tiene que renovarse. Volvé a iniciar sesión.</p>
      <button onClick={reingresar} className="bg-black text-yellow-400 font-black text-sm px-4 py-2 rounded-xl shrink-0">Ingresar de nuevo</button>
    </div>
  );
}
