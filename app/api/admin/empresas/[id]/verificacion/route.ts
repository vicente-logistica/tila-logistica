import { procesarVerificarEmpresa } from "../../../../../lib/empresas/adminEmpresas";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, leerJson, JSON_INVALIDO, ejecutar } from "../../../../empresas/_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/admin/empresas/[id]/verificacion — aprobar / rechazar / suspender / reactivar (solo admin). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("admin-verificar", async () => {
    const body = await leerJson(req);
    if (body === JSON_INVALIDO) return responder({ status: 400, body: { error: "Body JSON inválido" } });
    return responder(await procesarVerificarEmpresa(supabaseServicio(), s.userId, id, body));
  });
}
