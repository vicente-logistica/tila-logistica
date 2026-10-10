import { procesarListarEmpresasAdmin } from "../../../lib/empresas/adminEmpresas";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, ejecutar } from "../../empresas/_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/empresas?estado=&tipo= — empresas para verificar (solo admin con sesión firmada). */
export async function GET(req: Request) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const q = new URL(req.url).searchParams;
  return ejecutar("admin-listar", async () =>
    responder(await procesarListarEmpresasAdmin(supabaseServicio(), s.userId, { estado: q.get("estado"), tipo: q.get("tipo") })));
}
