import { NextResponse } from "next/server";
import { accountExportKinds } from "@crm/shared";
import { apiForward, relay } from "@/lib/api";

const KINDS: readonly string[] = [...accountExportKinds, "summary"];

// Copia de los datos de la empresa: el resumen o un tramo de una de las listas.
export async function GET(req: Request, { params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (!KINDS.includes(kind)) return NextResponse.json({ message: "No existe" }, { status: 404 });
  const qs = new URL(req.url).searchParams.toString();
  return relay(await apiForward(`/export/${kind}${qs ? `?${qs}` : ""}`));
}
