"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useModuloEmpresas } from "../hooks/useMisEmpresas";

/**
 * Registro de EMPRESA DADORA DE CARGAS — formulario histórico del commit d19b4b2 (CUIT, razón social, responsable,
 * teléfono, email, contraseña, dirección fiscal y depósito), modernizado: se envía a /api/empresas/registro-dadora
 * (servidor, contraseña cifrada, CUIT validado y consentimiento legal). El registro de particulares sigue en
 * /registro-cliente sin cambios.
 */
const CAMPO = "w-full bg-zinc-900 border border-zinc-700 text-white p-4 rounded-2xl outline-none focus:border-yellow-400";

export default function RegistroEmpresaPage() {
  const router = useRouter();
  const modulo = useModuloEmpresas();

  const [cuit, setCuit] = useState("");
  const [razon, setRazon] = useState("");
  const [fantasia, setFantasia] = useState("");
  const [contacto, setContacto] = useState("");
  const [telefono, setTelefono] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmar, setConfirmar] = useState("");
  const [direccion, setDireccion] = useState("");
  const [depositoNombre, setDepositoNombre] = useState("");
  const [deposito, setDeposito] = useState("");
  const [aceptaTerminos, setAceptaTerminos] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registrar = async () => {
    setError(null);
    if (!cuit.trim())          return setError("El CUIT es obligatorio");
    if (!razon.trim())         return setError("La razón social es obligatoria");
    if (!contacto.trim())      return setError("Indicá el responsable o contacto");
    if (!telefono.trim())      return setError("El teléfono es obligatorio");
    if (!email.trim())         return setError("El email es obligatorio");
    if (password.length < 8)   return setError("La contraseña debe tener al menos 8 caracteres");
    if (password !== confirmar) return setError("Las contraseñas no coinciden");
    if (!direccion.trim())     return setError("La dirección fiscal es obligatoria");
    if (!deposito.trim())      return setError("Indicá el depósito o punto de carga principal");
    if (!aceptaTerminos)       return setError("Debés aceptar los Términos y Condiciones y la Política de Privacidad");

    setLoading(true);
    try {
      const res = await fetch("/api/empresas/registro-dadora", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cuit, razon_social: razon, nombre_fantasia: fantasia, contacto_nombre: contacto, telefono, email, password,
          direccion_fiscal: direccion, deposito_nombre: depositoNombre, deposito_direccion: deposito, acepta_terminos: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo registrar la empresa"); return; }
      // Mismo flujo que el alta de particular: datos seguros en localStorage y al panel de dador.
      localStorage.setItem("usuario", JSON.stringify(data.usuario));
      router.push("/panel-cliente");
    } catch {
      setError("Error de conexión. Intentá de nuevo.");
    } finally {
      setLoading(false);
    }
  };

  if (!modulo.dadora) {
    return (
      <main className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 text-center">
        <p className="text-zinc-400 mb-6">El registro de empresas todavía no está disponible.</p>
        <Link href="/crear-cuenta" className="text-yellow-400 hover:underline">Volver</Link>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 py-8">
      <section className="w-full max-w-md flex flex-col items-center">
        <h1 className="text-3xl font-black text-yellow-400 mb-1 text-center">Registro de empresa</h1>
        <p className="text-zinc-500 text-sm mb-8 text-center">Empresa dadora de cargas — TILA verifica los datos antes de aprobarla</p>

        <div className="w-full space-y-4">
          <p className="text-zinc-400 text-xs font-black tracking-widest">DATOS DE LA EMPRESA</p>
          <input inputMode="numeric" placeholder="CUIT (11 dígitos)" value={cuit} onChange={(e) => setCuit(e.target.value)} className={CAMPO} />
          <input placeholder="Razón social" value={razon} onChange={(e) => setRazon(e.target.value)} className={CAMPO} />
          <input placeholder="Nombre de fantasía (opcional)" value={fantasia} onChange={(e) => setFantasia(e.target.value)} className={CAMPO} />
          <input placeholder="Dirección fiscal" value={direccion} onChange={(e) => setDireccion(e.target.value)} className={CAMPO} />

          <p className="text-zinc-400 text-xs font-black tracking-widest pt-2">DEPÓSITO / PUNTO DE CARGA PRINCIPAL</p>
          <input placeholder="Nombre (ej.: Depósito central) — opcional" value={depositoNombre} onChange={(e) => setDepositoNombre(e.target.value)} className={CAMPO} />
          <input placeholder="Dirección del depósito" value={deposito} onChange={(e) => setDeposito(e.target.value)} className={CAMPO} />

          <p className="text-zinc-400 text-xs font-black tracking-widest pt-2">RESPONSABLE Y ACCESO</p>
          <input placeholder="Responsable / contacto" value={contacto} onChange={(e) => setContacto(e.target.value)} className={CAMPO} />
          <input type="tel" placeholder="Teléfono" value={telefono} onChange={(e) => setTelefono(e.target.value)} className={CAMPO} />
          <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={CAMPO} />
          <input type="password" placeholder="Contraseña (mínimo 8 caracteres)" value={password} onChange={(e) => setPassword(e.target.value)} className={CAMPO} />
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
          ¿Sos particular? <Link href="/registro-cliente" className="text-yellow-400 hover:underline">Registrate acá</Link>
          {" · "}¿Ya tenés cuenta? <Link href="/login" className="text-yellow-400 hover:underline">Ingresá</Link>
        </p>
      </section>
    </main>
  );
}
