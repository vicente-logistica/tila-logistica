import { misEmpresas } from "../../../lib/empresas/autorizarEmpresa";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, ejecutar } from "../_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/mias — empresas del usuario de la SESIÓN (pertenencias activas, con roles y permisos). */
export async function GET(req: Request) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  return ejecutar("mias", async () => {
    const r = await misEmpresas(supabaseServicio(), s.userId);
    return r.ok ? responder({ status: 200, body: { ok: true, empresas: r.empresas, rol: r.rol } }) : responder({ status: r.status, body: { error: r.error } });
  });
}
