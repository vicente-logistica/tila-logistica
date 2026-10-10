import { procesarDetalleEmpresaAdmin } from "../../../../lib/empresas/adminEmpresas";
import { supabaseServicio, responder, moduloApagado, sesionOResponder, ejecutar, almacenDocumentos } from "../../../empresas/_lib/servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/empresas/[id] — detalle para verificar (miembros, depósitos y documentos con URL firmada). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const apagado = moduloApagado();
  if (apagado) return apagado;
  const s = sesionOResponder(req);
  if (!s.ok) return s.respuesta;
  const { id } = await params;
  return ejecutar("admin-detalle", async () => {
    const db = supabaseServicio();
    return responder(await procesarDetalleEmpresaAdmin({ db, almacen: almacenDocumentos(db) }, s.userId, id));
  });
}
