import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { resolverUsuario, CRITICA } from "../../../lib/auth/sesion";
import { motivoBloqueoCuenta } from "../../../lib/estadoCuenta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const _url     = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const _roleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!_url)     throw new Error("Falta SUPABASE_URL en variables de entorno (cargas/cancelar-chofer)");
if (!_roleKey) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en variables de entorno (cargas/cancelar-chofer)");

const supabaseAdmin = createClient(_url, _roleKey);

const ESTADOS_CANCELABLES = ["Chofer asignado", "En camino"];

export async function POST(req: Request) {
  const userId = resolverUsuario(req, CRITICA).userId;
  if (!userId) return NextResponse.json({ error: "No autorizado: falta x-user-id" }, { status: 401 });

  const { data: usuario, error: userError } = await supabaseAdmin
    .from("usuarios").select("id, rol, eliminado, estado_aprobacion").eq("id", userId).single();
  if (userError || !usuario)
    return NextResponse.json({ error: "No autorizado: usuario no encontrado" }, { status: 401 });
  if (usuario.rol !== "chofer")
    return NextResponse.json({ error: "Prohibido: solo choferes pueden cancelar por esta ruta" }, { status: 403 });
  // Operación EN CURSO: se permite terminar lo ya aceptado aunque la cuenta esté suspendida; una eliminada no.
  { const bloqueo = motivoBloqueoCuenta(usuario, "en_curso"); if (bloqueo) return NextResponse.json({ error: bloqueo }, { status: 403 }); }

  let carga_id: unknown;
  try { ({ carga_id } = await req.json()); } catch {
    return NextResponse.json({ error: "Body JSON inválido" }, { status: 400 });
  }
  if (!carga_id) return NextResponse.json({ error: "Falta carga_id" }, { status: 400 });

  const { data: carga, error: cargaError } = await supabaseAdmin
    .from("cargas").select("id, estado, chofer_id").eq("id", carga_id).single();
  if (cargaError || !carga)
    return NextResponse.json({ error: "Carga no encontrada" }, { status: 404 });

  if (String(carga.chofer_id) !== String(userId))
    return NextResponse.json({ error: "Prohibido: este viaje no te pertenece" }, { status: 403 });

  if (!ESTADOS_CANCELABLES.includes(carga.estado))
    return NextResponse.json(
      { error: `No se puede cancelar en estado "${carga.estado}". Solo antes de "Carga retirada".` },
      { status: 422 },
    );

  const { error: updateError } = await supabaseAdmin
    .from("cargas")
    .update({
      estado:          "Cancelado por chofer",
      chofer_id:       null,
      tracking:        false,
      hora_inicio:     null,
      hora_aceptacion: null,
    })
    .eq("id", carga_id);

  if (updateError) {
    console.error("[cancelar-chofer] error UPDATE:", updateError.message);
    return NextResponse.json({ error: "Error al cancelar el viaje" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
