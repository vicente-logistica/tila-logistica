"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useModuloEmpresas } from "../hooks/useMisEmpresas";

/**
 * Registro de EMPRESA TRANSPORTISTA (fase 4). Se envía a /api/empresas/registro-transportista (servidor, contraseña
 * cifrada, CUIT validado y consentimiento legal). La cuenta que se crea SOLO gestiona la empresa: si el titular también
 * maneja, debe usar su cuenta de chofer de TILA y registrar la empresa desde su panel (misma cuenta para las dos cosas).
 */
const CAMPO = "w-full bg-zinc-900 border border-zinc-700 text-white p-4 rounded-2xl outline-none focus:border-yellow-400";
const POLITICAS: [string, string][] = [
  ["ambos", "Choferes y despachantes"],
  ["chofer", "Solo los choferes"],
  ["despachante", "Solo los despachantes"],
];

export default function RegistroTransportistaPage() {
  const router = useRouter();
  const modulo = useModuloEmpresas();
  const [f, setF] = useState<Record<string, string>>({ politica_aceptacion: "ambos" });
  const [confirmar, setConfirmar] = useState("");
  const [aceptaTerminos, setAceptaTerminos] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const campo = (k: string) => ({ value: f[k] ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value }) });

  const registrar = async () => {
    setError(null);
    if (!f.cuit?.trim())             return setError("El CUIT es obligatorio");
    if (!f.razon_social?.trim())     return setError("La razón social es obligatoria");
    if (!f.direccion_fiscal?.trim()) return setError("La dirección fiscal es obligatoria");
    if (!f.contacto_nombre?.trim())  return setError("Indicá el responsable");
    if (!f.telefono?.trim())         return setError("El teléfono es obligatorio");
    if (!f.email?.trim())            return setError("El email es obligatorio");
    if ((f.password ?? "").length < 8) return setError("La contraseña debe tener al menos 8 caracteres");
    if (f.password !== confirmar)    return setError("Las contraseñas no coinciden");
    if (!aceptaTerminos)             return setError("Debés aceptar los Términos y Condiciones y la Política de Privacidad");

    setLoading(true);
    try {
      const res = await fetch("/api/empresas/registro-transportista", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...f, acepta_terminos: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo registrar la empresa"); return; }
      localStorage.setItem("usuario", JSON.stringify(data.usuario));
      router.push("/empresa");
    } catch {
      setError("Error de conexión. Intentá de nuevo.");
    } finally {
      setLoading(false);
    }
  };

  if (!modulo.transportista) {
    return (
      <main className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 text-center">
        <p className="text-zinc-400 mb-6">El registro de empresas transportistas todavía no está disponible.</p>
        <Link href="/crear-cuenta" className="text-yellow-400 hover:underline">Volver</Link>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 py-8">
      <section className="w-full max-w-md flex flex-col items-center">
        <h1 className="text-3xl font-black text-yellow-400 mb-1 text-center">Empresa transportista</h1>
        <p className="text-zinc-500 text-sm mb-6 text-center">TILA verifica la documentación antes de habilitar viajes.</p>

        <div className="w-full bg-zinc-900 border border-yellow-400/40 rounded-2xl p-4 mb-6 text-sm text-zinc-300">
          ¿Vos también manejás? Usá tu cuenta de chofer de TILA: <Link href="/login" className="text-yellow-400 hover:underline">ingresá</Link> y
          registrá la empresa desde tu panel. Así administrás y manejás con la misma cuenta.
        </div>

        <div className="w-full space-y-4">
          <p className="text-zinc-400 text-xs font-black tracking-widest">DATOS DE LA EMPRESA</p>
          <input inputMode="numeric" placeholder="CUIT (11 dígitos)" {...campo("cuit")} className={CAMPO} />
          <input placeholder="Razón social" {...campo("razon_social")} className={CAMPO} />
          <input placeholder="Nombre de fantasía (opcional)" {...campo("nombre_fantasia")} className={CAMPO} />
          <input placeholder="Dirección fiscal" {...campo("direccion_fiscal")} className={CAMPO} />
          <label className="block text-zinc-400 text-sm">
            ¿Quién puede aceptar cargas para la empresa?
            <select value={f.politica_aceptacion} onChange={(e) => setF({ ...f, politica_aceptacion: e.target.value })} className={`${CAMPO} mt-2`}>
              {POLITICAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>

          <p className="text-zinc-400 text-xs font-black tracking-widest pt-2">RESPONSABLE Y ACCESO</p>
          <input placeholder="Nombre del responsable" {...campo("contacto_nombre")} className={CAMPO} />
          <input type="tel" placeholder="Teléfono" {...campo("telefono")} className={CAMPO} />
          <input type="email" placeholder="Email" {...campo("email")} className={CAMPO} />
          <input type="password" placeholder="Contraseña (mínimo 8 caracteres)" {...campo("password")} className={CAMPO} />
          <input type="password" placeholder="Confirmar contraseña" value={confirmar} onChange={(e) => setConfirmar(e.target.value)} className={CAMPO} />

          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" checked={aceptaTerminos} onChange={(e) => setAceptaTerminos(e.target.checked)} className="mt-1 accent-yellow-400 w-4 h-4 flex-shrink-0" />
            <span className="text-zinc-400 text-sm">
              He leído y acepto los{" "}
              <Link href="/terminos" target="_blank" className="text-yellow-400 hover:underline">Términos y Condiciones</Link>
              {" "}y la{" "}
              <Link href="/privacidad" target="_blank" className="text-yellow-400 hover:underline">Política de Privacidad</Link>.
            </span>
          </label>

          {error && <div className="bg-red-900/50 border border-red-700 text-red-300 text-sm rounded-2xl px-4 py-3">{error}</div>}

          <button onClick={registrar} disabled={loading || !aceptaTerminos}
            className={`w-full font-black text-xl py-5 rounded-3xl transition ${loading || !aceptaTerminos ? "bg-zinc-700 text-zinc-400 cursor-not-allowed" : "bg-yellow-400 hover:bg-yellow-500 text-black hover:scale-105"}`}>
            {loading ? "REGISTRANDO..." : "REGISTRAR EMPRESA"}
          </button>
        </div>

        <p className="text-zinc-600 text-sm mt-8 text-center">
          ¿Ya tenés cuenta? <Link href="/login" className="text-yellow-400 hover:underline">Ingresá</Link>
        </p>
      </section>
    </main>
  );
}
