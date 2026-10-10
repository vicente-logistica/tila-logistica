"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Estado del módulo de empresas y empresas del usuario (pertenencias activas), leído del SERVIDOR con la sesión
 * firmada (cookie). Si el módulo está apagado (404) o no hay sesión segura (401), devuelve vacío y las pantallas se
 * comportan exactamente como antes. `rol` es el rol de la cuenta según el servidor (cliente, chofer, empresa).
 */
export interface EmpresaDelUsuario {
  empresa_id: string;
  tipo: "dadora" | "transportista";
  razon_social: string;
  estado_verificacion: "pendiente" | "aprobada" | "rechazada" | "suspendida";
  roles: string[];
  permisos: string[];
}

// cuenta_suspendida: TILA suspendió o rechazó la cuenta (403): no gestiona empresas.
type EstadoCarga = "cargando" | "ok" | "apagado" | "sin_sesion" | "cuenta_suspendida" | "error";

export function useModuloEmpresas() {
  const [modulo, setModulo] = useState<{ dadora: boolean; transportista: boolean }>({ dadora: false, transportista: false });
  useEffect(() => {
    let vivo = true;
    fetch("/api/empresas/modulo", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (vivo && d) setModulo({ dadora: !!d.dadora, transportista: !!d.transportista }); })
      .catch(() => {});
    return () => { vivo = false; };
  }, []);
  return modulo;
}

async function pedirMisEmpresas(): Promise<{ empresas: EmpresaDelUsuario[]; estado: EstadoCarga; rol?: string | null }> {
  try {
    const r = await fetch("/api/empresas/mias", { cache: "no-store", credentials: "same-origin" });
    if (r.status === 404) return { empresas: [], estado: "apagado" };
    if (r.status === 401) return { empresas: [], estado: "sin_sesion" };
    if (r.status === 403) return { empresas: [], estado: "cuenta_suspendida" };
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.ok) return { empresas: [], estado: "error" };
    return { empresas: Array.isArray(d.empresas) ? d.empresas : [], estado: "ok", rol: typeof d.rol === "string" ? d.rol : null };
  } catch {
    return { empresas: [], estado: "error" };
  }
}

export function useMisEmpresas(activo = true) {
  const [datos, setDatos] = useState<{ empresas: EmpresaDelUsuario[]; estado: EstadoCarga; rol?: string | null }>({ empresas: [], estado: "cargando" });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    pedirMisEmpresas().then((d) => { if (vivo) setDatos(d); });
    return () => { vivo = false; };
  }, [activo, version]);

  const recargar = useCallback(async () => { setVersion((v) => v + 1); }, []);
  return activo ? { ...datos, recargar } : { empresas: [] as EmpresaDelUsuario[], estado: "apagado" as EstadoCarga, rol: null, recargar };
}
