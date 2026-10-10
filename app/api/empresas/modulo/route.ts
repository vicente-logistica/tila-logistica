import { NextResponse } from "next/server";
import { dadoraHabilitada, transportistaHabilitada } from "../../../lib/empresas/modulo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/empresas/modulo — qué partes del módulo de empresas están activas (público, sin datos). */
export async function GET() {
  return NextResponse.json(
    { dadora: dadoraHabilitada(), transportista: transportistaHabilitada() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
