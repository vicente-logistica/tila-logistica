"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Invitación a una empresa transportista. El token viaja en el fragmento de la URL (#t=…): no llega al servidor con la
 * navegación ni queda en registros; la página lo envía en el body de pedidos POST.
 *   · Con sesión: aceptar o rechazar (el servidor verifica que el email o DNI de la cuenta sea el invitado).
 *   · Sin sesión: ingresar, o crear una cuenta de empresa si es una invitación por email para administrador/despachante.
 *     Los choferes usan su cuenta de chofer de TILA.
 */
const CAMPO = "w-full bg-zinc-900 border border-zinc-700 text-white p-4 rounded-2xl outline-none focus:border-yellow-400";
const ROLES: Record<string, string> = { administrador: "Administrador", despachante: "Despachante", chofer: "Chofer" };

type Info = { empresa: { razon_social: string; estado_verificacion: string }; roles: string[]; expira_at: string; email: string | null; por_dni: boolean; requiere_cuenta_chofer: boolean; puede_crear_cuenta: boolean };

async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: "POST", cache: "no-store", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}

async function cargar(): Promise<{ token: string; info: Info | null; error: string | null; conSesion: boolean }> {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("t") ?? "";
  if (!token) return { token, info: null, error: "El enlace de invitación está incompleto.", conSesion: false };
  const [v, s] = await Promise.all([post("/api/empresas/invitaciones/ver", { token }), fetch("/api/empresas/mias", { cache: "no-store", credentials: "same-origin" }).catch(() => null)]);
  return { token, info: v.ok ? v.d : null, error: v.ok ? null : v.d.error ?? "Invitación no disponible.", conSesion: !!s?.ok };
}

export default function InvitacionEmpresaPage() {
  const router = useRouter();
  const [estado, setEstado] = useState<{ token: string; info: Info | null; error: string | null; conSesion: boolean } | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [acepta, setAcepta] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let vivo = true;
    cargar().then((x) => { if (vivo) setEstado(x); });
    return () => { vivo = false; };
  }, []);

  const responder = async (accion: "aceptar" | "rechazar") => {
    if (!estado) return;
    setEnviando(true);
    const r = await post(`/api/empresas/invitaciones/${accion}`, { token: estado.token });
    setEnviando(false);
    if (!r.ok) { setMensaje(r.d.error ?? "No se pudo completar"); return; }
    if (accion === "aceptar") router.push("/empresa"); else setMensaje("Invitación rechazada.");
  };
  const registrarse = async () => {
    if (!estado) return;
    if ((f.password ?? "").length < 8) return setMensaje("La contraseña debe tener al menos 8 caracteres");
    if (f.password !== f.confirmar) return setMensaje("Las contraseñas no coinciden");
    setEnviando(true);
    const r = await post("/api/empresas/invitaciones/registro", { token: estado.token, nombre: f.nombre ?? "", telefono: f.telefono ?? "", password: f.password, acepta_terminos: acepta });
    setEnviando(false);
    if (!r.ok) { setMensaje(r.d.error ?? "No se pudo crear la cuenta"); return; }
    localStorage.setItem("usuario", JSON.stringify(r.d.usuario));
    router.push("/empresa");
  };

  return (
    <main className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 py-8">
      <section className="w-full max-w-md space-y-5">
        <h1 className="text-3xl font-black text-yellow-400 text-center">Invitación</h1>
        {!estado ? <p className="text-zinc-500 text-center animate-pulse">Cargando…</p>
          : !estado.info ? <p className="text-zinc-400 text-center">{estado.error}</p>
          : (
            <>
              <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-2">
                <p className="text-zinc-400 text-sm">Te invitaron a sumarte a</p>
                <p className="text-2xl font-black">{estado.info.empresa.razon_social}</p>
                <p className="text-zinc-300 text-sm">Como: {estado.info.roles.map((r) => ROLES[r] ?? r).join(", ")}</p>
                {estado.info.email && <p className="text-zinc-500 text-xs">Para: {estado.info.email}</p>}
                <p className="text-zinc-500 text-xs">Vence: {new Date(estado.info.expira_at).toLocaleDateString("es-AR")}</p>
              </div>

              {estado.conSesion ? (
                <div className="flex gap-3">
                  <button onClick={() => responder("aceptar")} disabled={enviando} className="flex-1 bg-yellow-400 hover:bg-yellow-500 text-black font-black py-4 rounded-2xl">Aceptar</button>
                  <button onClick={() => responder("rechazar")} disabled={enviando} className="flex-1 border border-zinc-600 text-zinc-300 font-black py-4 rounded-2xl">Rechazar</button>
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-zinc-400 text-sm">
                    {estado.info.requiere_cuenta_chofer
                      ? "Para sumarte como chofer necesitás tu cuenta de chofer de TILA (con el mismo email o DNI). Ingresá y volvé a abrir este enlace."
                      : "Si ya tenés cuenta en TILA, ingresá y volvé a abrir este enlace."}
                  </p>
                  <div className="flex gap-3 text-sm">
                    <Link href="/login" className="flex-1 text-center bg-yellow-400 text-black font-black py-3 rounded-2xl">Ingresar</Link>
                    {estado.info.requiere_cuenta_chofer && <Link href="/registro-chofer" className="flex-1 text-center border border-yellow-400 text-yellow-400 font-black py-3 rounded-2xl">Registrarme como chofer</Link>}
                  </div>
                  {estado.info.puede_crear_cuenta && (
                    <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3">
                      <p className="font-black">¿No tenés cuenta? Creala con el email invitado</p>
                      <input placeholder="Tu nombre" value={f.nombre ?? ""} onChange={(e) => setF({ ...f, nombre: e.target.value })} className={CAMPO} />
                      <input type="tel" placeholder="Teléfono" value={f.telefono ?? ""} onChange={(e) => setF({ ...f, telefono: e.target.value })} className={CAMPO} />
                      <input type="password" placeholder="Contraseña (mínimo 8 caracteres)" value={f.password ?? ""} onChange={(e) => setF({ ...f, password: e.target.value })} className={CAMPO} />
                      <input type="password" placeholder="Confirmar contraseña" value={f.confirmar ?? ""} onChange={(e) => setF({ ...f, confirmar: e.target.value })} className={CAMPO} />
                      <label className="flex items-start gap-3 cursor-pointer text-sm text-zinc-400">
                        <input type="checkbox" checked={acepta} onChange={(e) => setAcepta(e.target.checked)} className="mt-1 accent-yellow-400 w-4 h-4" />
                        <span>Acepto los <Link href="/terminos" target="_blank" className="text-yellow-400 hover:underline">Términos y Condiciones</Link> y la <Link href="/privacidad" target="_blank" className="text-yellow-400 hover:underline">Política de Privacidad</Link>.</span>
                      </label>
                      <button onClick={registrarse} disabled={enviando || !acepta} className={`w-full font-black py-4 rounded-2xl ${enviando || !acepta ? "bg-zinc-700 text-zinc-400" : "bg-yellow-400 text-black"}`}>Crear cuenta y aceptar</button>
                    </div>
                  )}
                </div>
              )}
              {mensaje && <div className="bg-zinc-900 border border-zinc-700 rounded-2xl px-4 py-3 text-sm text-zinc-300">{mensaje}</div>}
            </>
          )}
      </section>
    </main>
  );
}
