"use client";

import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";

/**
 * Documentación de una empresa (bucket PRIVADO `documentacion-empresas`). El servidor decide la ruta del archivo y emite
 * un token de subida firmado; al confirmar verifica que el archivo exista y sea de esta empresa. Las descargas son URLs
 * firmadas de corta duración. Los tipos de documento (y cuáles son obligatorios) los define el servidor según el tipo de
 * empresa.
 */
const CAMPO = "w-full bg-black border border-zinc-700 text-white p-3 rounded-xl outline-none focus:border-yellow-400";
type Documento = { id: string; tipo: string; nombre: string; vencimiento: string | null; estado_validacion: string; motivo_rechazo: string | null; url: string | null };
type TipoDoc = { nombre: string; obligatorio: boolean; vence: boolean };

async function api(url: string, metodo = "GET", body?: unknown) {
  const r = await fetch(url, { method: metodo, cache: "no-store", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}

export default function DocumentacionEmpresa({ empresaId }: { empresaId: string }) {
  const [documentos, setDocumentos] = useState<Documento[]>([]);
  const [tipos, setTipos] = useState<Record<string, TipoDoc>>({});
  const [mensaje, setMensaje] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    api(`/api/empresas/${empresaId}/documentacion`).then((r) => {
      if (!vivo) return;
      if (r.ok) { setDocumentos(r.d.documentos ?? []); setTipos(r.d.tipos ?? {}); } else setMensaje(r.d.error ?? "No se pudo cargar la documentación");
    });
    return () => { vivo = false; };
  }, [empresaId]);

  const subir = async (tipo: string, archivo: File, vencimiento: string) => {
    setMensaje("Subiendo…");
    const ext = (archivo.name.split(".").pop() ?? "").toLowerCase();
    const p = await api(`/api/empresas/${empresaId}/documentacion`, "POST", { tipo, extension: ext });
    if (!p.ok) { setMensaje(p.d.error ?? "No se pudo preparar la subida"); return; }
    const up = await supabase.storage.from("documentacion-empresas").uploadToSignedUrl(p.d.ruta, p.d.token, archivo);
    if (up.error) { setMensaje("No se pudo subir el archivo"); return; }
    const c = await api(`/api/empresas/${empresaId}/documentacion/confirmar`, "POST", { tipo, ruta: p.d.ruta, vencimiento: vencimiento || null });
    setMensaje(c.ok ? "Documento enviado: queda pendiente de validación." : c.d.error ?? "No se pudo registrar el documento");
    if (c.ok) setDocumentos(c.d.documentos ?? []);
  };

  return (
    <div className="space-y-4">
      {mensaje && <p className="text-sm text-zinc-300">{mensaje}</p>}
      {Object.entries(tipos).map(([tipo, def]) => (
        <FilaDocumento key={tipo} tipo={tipo} def={def} doc={documentos.find((d) => d.tipo === tipo)} alSubir={subir} />
      ))}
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
