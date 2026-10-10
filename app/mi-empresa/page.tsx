"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useProtegerRuta } from "../hooks/useProtegerRuta";
import { useModuloEmpresas, useMisEmpresas } from "../hooks/useMisEmpresas";
import { supabase } from "../lib/supabase";

/**
 * Gestión de la EMPRESA DADORA (titular / administrador): estado de verificación, datos, depósitos y documentación.
 * Todo pasa por /api/empresas/* con la sesión firmada; el servidor decide la empresa y los permisos.
 * Si la cuenta es de un particular, ofrece registrar su empresa (conserva la cuenta y el historial).
 */
const CAMPO = "w-full bg-black border border-zinc-700 text-white p-3 rounded-xl outline-none focus:border-yellow-400";
const ESTADOS: Record<string, { texto: string; clase: string }> = {
  pendiente:  { texto: "En verificación", clase: "text-yellow-400 border-yellow-400" },
  aprobada:   { texto: "Verificada", clase: "text-green-400 border-green-400" },
  rechazada:  { texto: "Rechazada", clase: "text-red-400 border-red-400" },
  suspendida: { texto: "Suspendida", clase: "text-red-400 border-red-400" },
};

type Empresa = Record<string, string | null>;
type Deposito = { id: string; nombre: string; direccion: string };
type Documento = { id: string; tipo: string; nombre: string; vencimiento: string | null; estado_validacion: string; motivo_rechazo: string | null; url: string | null };
type TipoDoc = { nombre: string; obligatorio: boolean; vence: boolean };

async function api(url: string, metodo = "GET", body?: unknown) {
  const r = await fetch(url, { method: metodo, cache: "no-store", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}

/** Datos de la empresa y, si el usuario puede gestionarla, su documentación (sin tocar estado de React). */
async function pedirEmpresa(empresaId: string) {
  const empresa = await api(`/api/empresas/${empresaId}`);
  const documentos = empresa.ok && (empresa.d.permisos ?? []).includes("gestionar_documentacion")
    ? await api(`/api/empresas/${empresaId}/documentacion`) : null;
  return { empresa, documentos };
}

export default function MiEmpresaPage() {
  const { autorizado } = useProtegerRuta("cliente");
  const modulo = useModuloEmpresas();
  const { empresas, estado, recargar } = useMisEmpresas(true);
  const dadora = empresas.find((e) => e.tipo === "dadora");

  if (!autorizado) return null;
  return (
    <main className="min-h-screen bg-black text-white px-4 py-8">
      <section className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-3xl font-black text-yellow-400">Mi empresa</h1>
          <Link href="/panel-cliente" className="text-zinc-400 hover:text-yellow-400 text-sm">← Volver al panel</Link>
        </div>
        {!modulo.dadora || estado === "apagado" ? (
          <p className="text-zinc-400">La gestión de empresas todavía no está disponible.</p>
        ) : estado === "sin_sesion" ? (
          <p className="text-zinc-400">Por seguridad, cerrá sesión y volvé a ingresar para gestionar tu empresa.</p>
        ) : estado === "cuenta_suspendida" ? (
          <p className="text-red-400">Tu cuenta está suspendida. Contactá a TILA para reactivarla.</p>
        ) : estado === "cargando" ? (
          <p className="text-zinc-500 animate-pulse">Cargando…</p>
        ) : dadora ? (
          <GestionEmpresa empresaId={dadora.empresa_id} />
        ) : (
          <ConvertirEnEmpresa alTerminar={recargar} />
        )}
      </section>
    </main>
  );
}

function GestionEmpresa({ empresaId }: { empresaId: string }) {
  const [empresa, setEmpresa] = useState<Empresa | null>(null);
  const [permisos, setPermisos] = useState<string[]>([]);
  const [depositos, setDepositos] = useState<Deposito[]>([]);
  const [documentos, setDocumentos] = useState<Documento[]>([]);
  const [tipos, setTipos] = useState<Record<string, TipoDoc>>({});
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [edicion, setEdicion] = useState<Record<string, string>>({});
  const [nuevoDep, setNuevoDep] = useState({ nombre: "", direccion: "" });

  const aplicar = useCallback((x: Awaited<ReturnType<typeof pedirEmpresa>>) => {
    const e = x.empresa;
    if (!e.ok) { setMensaje(e.d.error ?? "No se pudo cargar la empresa"); return; }
    setEmpresa(e.d.empresa); setPermisos(e.d.permisos ?? []); setDepositos(e.d.depositos ?? []);
    setEdicion({ nombre_fantasia: e.d.empresa.nombre_fantasia ?? "", direccion_fiscal: e.d.empresa.direccion_fiscal ?? "",
      contacto_nombre: e.d.empresa.contacto_nombre ?? "", contacto_telefono: e.d.empresa.contacto_telefono ?? "", contacto_email: e.d.empresa.contacto_email ?? "" });
    if (x.documentos?.ok) { setDocumentos(x.documentos.d.documentos ?? []); setTipos(x.documentos.d.tipos ?? {}); }
  }, []);
  const cargar = useCallback(async () => aplicar(await pedirEmpresa(empresaId)), [empresaId, aplicar]);
  useEffect(() => {
    let vivo = true;
    pedirEmpresa(empresaId).then((x) => { if (vivo) aplicar(x); });
    return () => { vivo = false; };
  }, [empresaId, aplicar]);

  const guardarDatos = async () => {
    const r = await api(`/api/empresas/${empresaId}`, "PATCH", edicion);
    setMensaje(r.ok ? "Datos guardados." : r.d.error ?? "No se pudo guardar");
    if (r.ok) void cargar();
  };
  const agregarDeposito = async () => {
    const r = await api(`/api/empresas/${empresaId}/depositos`, "POST", nuevoDep);
    setMensaje(r.ok ? "Depósito agregado." : r.d.error ?? "No se pudo agregar");
    if (r.ok) { setNuevoDep({ nombre: "", direccion: "" }); setDepositos(r.d.depositos ?? []); }
  };
  const desactivarDeposito = async (id: string) => {
    const r = await api(`/api/empresas/${empresaId}/depositos/${id}`, "PATCH", { activo: false });
    if (r.ok) setDepositos(r.d.depositos ?? []); else setMensaje(r.d.error ?? "No se pudo desactivar");
  };
  const subirDocumento = async (tipo: string, archivo: File, vencimiento: string) => {
    setMensaje("Subiendo…");
    const ext = (archivo.name.split(".").pop() ?? "").toLowerCase();
    const p = await api(`/api/empresas/${empresaId}/documentacion`, "POST", { tipo, extension: ext });
    if (!p.ok) { setMensaje(p.d.error ?? "No se pudo preparar la subida"); return; }
    // Subida directa al bucket PRIVADO con el token firmado que emitió el servidor (sin policies públicas).
    const up = await supabase.storage.from("documentacion-empresas").uploadToSignedUrl(p.d.ruta, p.d.token, archivo);
    if (up.error) { setMensaje("No se pudo subir el archivo"); return; }
    const c = await api(`/api/empresas/${empresaId}/documentacion/confirmar`, "POST", { tipo, ruta: p.d.ruta, vencimiento: vencimiento || null });
    setMensaje(c.ok ? "Documento enviado: queda pendiente de validación." : c.d.error ?? "No se pudo registrar el documento");
    if (c.ok) setDocumentos(c.d.documentos ?? []);
  };

  if (!empresa) return <p className="text-zinc-500">{mensaje ?? "Cargando…"}</p>;
  const est = ESTADOS[String(empresa.estado_verificacion)] ?? ESTADOS.pendiente;
  const puede = (p: string) => permisos.includes(p);

  return (
    <div className="space-y-6">
      <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6">
        <p className="text-2xl font-black">{empresa.razon_social}</p>
        <p className="text-zinc-500 text-sm">CUIT {empresa.cuit}</p>
        <span className={`inline-block mt-3 border rounded-full px-3 py-1 text-xs font-black ${est.clase}`}>{est.texto}</span>
        {empresa.motivo_verificacion && <p className="text-zinc-400 text-sm mt-2">{empresa.motivo_verificacion}</p>}
        {empresa.estado_verificacion === "pendiente" && <p className="text-zinc-500 text-xs mt-2">Podés publicar cargas mientras TILA verifica la documentación.</p>}
      </div>

      {mensaje && <div className="bg-zinc-900 border border-zinc-700 rounded-2xl px-4 py-3 text-sm text-zinc-300">{mensaje}</div>}

      {puede("editar_empresa") && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3">
          <h2 className="text-xl font-black text-yellow-400">Datos</h2>
          {[["nombre_fantasia", "Nombre de fantasía"], ["direccion_fiscal", "Dirección fiscal"], ["contacto_nombre", "Responsable"],
            ["contacto_telefono", "Teléfono de contacto"], ["contacto_email", "Email de contacto"]].map(([k, l]) => (
            <input key={k} placeholder={l} value={edicion[k] ?? ""} onChange={(e) => setEdicion({ ...edicion, [k]: e.target.value })} className={CAMPO} />
          ))}
          <button onClick={guardarDatos} className="bg-yellow-400 hover:bg-yellow-500 text-black font-black px-6 py-3 rounded-2xl">Guardar</button>
        </div>
      )}

      {puede("publicar_cargas") && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3">
          <h2 className="text-xl font-black text-yellow-400">Depósitos y puntos de carga</h2>
          {depositos.length === 0 && <p className="text-zinc-500 text-sm">Sin depósitos activos.</p>}
          {depositos.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-3 border border-zinc-800 rounded-2xl px-4 py-3">
              <div><p className="font-black">{d.nombre}</p><p className="text-zinc-400 text-sm">{d.direccion}</p></div>
              {puede("gestionar_depositos") && <button onClick={() => desactivarDeposito(d.id)} className="text-red-400 text-sm hover:underline">Quitar</button>}
            </div>
          ))}
          {puede("gestionar_depositos") && (
            <div className="grid gap-2 pt-2">
              <input placeholder="Nombre del depósito" value={nuevoDep.nombre} onChange={(e) => setNuevoDep({ ...nuevoDep, nombre: e.target.value })} className={CAMPO} />
              <input placeholder="Dirección" value={nuevoDep.direccion} onChange={(e) => setNuevoDep({ ...nuevoDep, direccion: e.target.value })} className={CAMPO} />
              <button onClick={agregarDeposito} className="bg-zinc-800 hover:bg-zinc-700 border border-yellow-400 text-yellow-400 font-black px-6 py-3 rounded-2xl">Agregar depósito</button>
            </div>
          )}
        </div>
      )}

      {puede("gestionar_documentacion") && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-4">
          <h2 className="text-xl font-black text-yellow-400">Documentación</h2>
          {Object.entries(tipos).map(([tipo, def]) => (
            <FilaDocumento key={tipo} tipo={tipo} def={def} doc={documentos.find((d) => d.tipo === tipo)} alSubir={subirDocumento} />
          ))}
        </div>
      )}
    </div>
  );
}

function FilaDocumento({ tipo, def, doc, alSubir }: { tipo: string; def: TipoDoc; doc?: Documento; alSubir: (t: string, f: File, v: string) => Promise<void> }) {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [vence, setVence] = useState("");
  return (
    <div className="border border-zinc-800 rounded-2xl p-4 space-y-2">
      <div className="flex justify-between gap-2">
        <p className="font-black">{def.nombre}{def.obligatorio && <span className="text-yellow-400"> *</span>}</p>
        {doc && <span className="text-xs text-zinc-400">{doc.estado_validacion}{doc.vencimiento ? ` · vence ${doc.vencimiento}` : ""}</span>}
      </div>
      {doc?.motivo_rechazo && <p className="text-red-400 text-xs">{doc.motivo_rechazo}</p>}
      {doc?.url && <a href={doc.url} target="_blank" rel="noreferrer" className="text-yellow-400 text-xs hover:underline">Ver archivo</a>}
      <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} className="text-sm text-zinc-400" />
      {def.vence && <input type="date" value={vence} onChange={(e) => setVence(e.target.value)} className={CAMPO} />}
      <button disabled={!archivo} onClick={() => archivo && alSubir(tipo, archivo, vence)}
        className={`font-black px-4 py-2 rounded-xl text-sm ${archivo ? "bg-yellow-400 text-black" : "bg-zinc-800 text-zinc-500"}`}>Enviar</button>
    </div>
  );
}

function ConvertirEnEmpresa({ alTerminar }: { alTerminar: () => Promise<void> }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const campos: [string, string][] = [["cuit", "CUIT (11 dígitos)"], ["razon_social", "Razón social"], ["nombre_fantasia", "Nombre de fantasía (opcional)"],
    ["direccion_fiscal", "Dirección fiscal"], ["contacto_nombre", "Responsable / contacto"], ["telefono", "Teléfono"],
    ["deposito_nombre", "Nombre del depósito (opcional)"], ["deposito_direccion", "Dirección del depósito principal"]];
  const enviar = async () => {
    setError(null); setEnviando(true);
    const r = await api("/api/empresas/convertir", "POST", f);
    setEnviando(false);
    if (!r.ok) { setError(r.d.error ?? "No se pudo registrar la empresa"); return; }
    await alTerminar();
  };
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 space-y-3">
      <h2 className="text-xl font-black text-yellow-400">¿Publicás cargas como empresa?</h2>
      <p className="text-zinc-400 text-sm">Registrá tu empresa. Conservás tu cuenta y tu historial; TILA verifica los datos.</p>
      {campos.map(([k, l]) => <input key={k} placeholder={l} value={f[k] ?? ""} onChange={(e) => setF({ ...f, [k]: e.target.value })} className={CAMPO} />)}
      {error && <div className="bg-red-900/50 border border-red-700 text-red-300 text-sm rounded-2xl px-4 py-3">{error}</div>}
      <button onClick={enviar} disabled={enviando} className="bg-yellow-400 hover:bg-yellow-500 text-black font-black px-6 py-3 rounded-2xl">{enviando ? "Enviando…" : "Registrar empresa"}</button>
    </div>
  );
}
