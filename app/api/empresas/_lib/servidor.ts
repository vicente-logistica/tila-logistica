import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requerirSesion } from "../../../lib/auth/requerirSesion";
import { dadoraHabilitada, transportistaHabilitada } from "../../../lib/empresas/modulo";
import { ErrorAislamiento } from "../../../lib/empresas/consultasEmpresa";
import { BUCKET_DOC_EMPRESAS, type AlmacenDocumentos } from "../../../lib/empresas/gestionDadora";

/**
 * Utilidades COMPARTIDAS por las rutas del módulo de empresas (carpeta `_lib`: privada, Next no la publica como ruta).
 *   · el cliente es SIEMPRE service_role (las tablas nuevas no tienen permisos para anon);
 *   · con TILA_MODULO_EMPRESAS=off toda ruta responde 404 sin tocar la base;
 *   · la identidad sale SIEMPRE de requerirSesion (sesión firmada; x-user-id se ignora).
 */

let cliente: SupabaseClient | null = null;
export function supabaseServicio(): SupabaseClient {
  if (cliente) return cliente;
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !clave) throw new Error("Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (módulo de empresas)");
  cliente = createClient(url, clave, { auth: { persistSession: false, autoRefreshToken: false } });
  return cliente;
}

export function responder(r: { status: number; body: Record<string, unknown> }): NextResponse {
  return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}

export const noDisponible = () => responder({ status: 404, body: { error: "No encontrado" } });

/** Módulo apagado → 404 (como si la ruta no existiera). */
export function moduloApagado(): NextResponse | null {
  return dadoraHabilitada() ? null : noDisponible();
}

/** Rutas de EMPRESAS TRANSPORTISTAS (fase 4): solo con TILA_MODULO_EMPRESAS=completo; si no, 404. */
export function moduloTransportistaApagado(): NextResponse | null {
  return transportistaHabilitada() ? null : noDisponible();
}

export function sesionOResponder(req: Request): { ok: true; userId: string } | { ok: false; respuesta: NextResponse } {
  const s = requerirSesion(req);
  return s.ok ? s : { ok: false, respuesta: responder({ status: s.status, body: s.body }) };
}

export const JSON_INVALIDO = Symbol("JSON_INVALIDO");
export async function leerJson(req: Request): Promise<unknown> {
  try { return await req.json(); } catch { return JSON_INVALIDO; }
}

/** Ejecuta el procesador; un error de aislamiento o inesperado nunca filtra detalles al navegador. */
export async function ejecutar(nombre: string, fn: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ErrorAislamiento) {
      console.error(`[empresas/${nombre}] bloqueado por aislamiento:`, e.message);
      return responder({ status: 400, body: { error: "Operación no permitida." } });
    }
    console.error(`[empresas/${nombre}] error:`, (e as Error)?.message ?? String(e));
    return responder({ status: 500, body: { error: "Error interno del servidor" } });
  }
}

/** Bucket PRIVADO de documentación de empresas: solo URLs firmadas de subida y de descarga. */
export function almacenDocumentos(db: SupabaseClient): AlmacenDocumentos {
  const bucket = () => db.storage.from(BUCKET_DOC_EMPRESAS);
  return {
    async crearUrlSubida(ruta) {
      const { data, error } = await bucket().createSignedUploadUrl(ruta);
      return error || !data ? { ok: false } : { ok: true, url: data.signedUrl, token: data.token };
    },
    async existe(ruta) {
      const i = ruta.lastIndexOf("/");
      const nombre = ruta.slice(i + 1);
      const { data, error } = await bucket().list(ruta.slice(0, i), { search: nombre, limit: 5 });
      return !error && (data ?? []).some((o) => o.name === nombre);
    },
    async crearUrlDescarga(ruta, segundos) {
      const { data, error } = await bucket().createSignedUrl(ruta, segundos);
      return error || !data ? null : data.signedUrl;
    },
  };
}
