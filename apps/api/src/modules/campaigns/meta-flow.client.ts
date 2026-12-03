import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { WhatsappConnectionService } from "../whatsapp/whatsapp-connection.service";

// Formularios de WhatsApp en Meta (Flows API):
//   POST   /{waba-id}/flows   crear (con flow_json y publish: true)
//   GET    /{flow-id}         estado (DRAFT, PUBLISHED…)
//   DELETE /{flow-id}         borrar un borrador
// https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/flowsapi

interface MetaError {
  message?: string;
  error_user_msg?: string;
  error_user_title?: string;
  code?: number;
}

/** Lo que pide Meta para publicar formularios, dicho una vez para todos los casos. */
export const FLOW_PUBLISH_HINT =
  "Para publicar formularios, Meta pide tener la empresa verificada en el Business Manager y buena calidad de mensajes en el número.";

/** El motivo de Meta en palabras de Driony, con la pista de la verificación cuando aplica. */
export function flowRefusal(error: MetaError | undefined, fallback: string): string {
  const reason = (error?.error_user_msg ?? error?.message ?? fallback).trim();
  return `Meta no publicó el formulario: ${reason.replace(/\.$/, "")}. ${FLOW_PUBLISH_HINT}`;
}

@Injectable()
export class MetaFlowClient {
  private readonly logger = new Logger("MetaFlows");

  constructor(private readonly connection: WhatsappConnectionService) {}

  /**
   * Crea el formulario y lo publica. Devuelve su id (el `flow_id` del botón).
   * Si Meta lo deja en borrador (errores o falta de verificación), se borra el
   * borrador y se explica el motivo: un borrador no se puede enviar a clientes.
   */
  async publish(name: string, flowJson: Record<string, unknown>): Promise<string> {
    const creds = await this.requireWaba();
    const base = `https://graph.facebook.com/${creds.version}`;
    const res = await fetch(`${base}/${creds.wabaId}/flows`, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, categories: ["OTHER"], flow_json: JSON.stringify(flowJson), publish: true }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      validation_errors?: { message?: string; error?: string }[];
      error?: MetaError;
    };
    if (!res.ok || !data.id) {
      this.logger.error(`Crear formulario falló: ${data.error?.message ?? res.status}`);
      throw new BadRequestException(flowRefusal(data.error, `HTTP ${res.status}`));
    }
    const problems = (data.validation_errors ?? []).map((e) => e.message ?? e.error).filter(Boolean);
    if (problems.length) {
      await this.removeDraft(data.id);
      throw new BadRequestException(`Meta no aceptó el formulario: ${problems.slice(0, 3).join("; ")}`);
    }
    const status = await this.status(data.id);
    if (status !== "PUBLISHED") {
      await this.removeDraft(data.id);
      throw new BadRequestException(flowRefusal(undefined, `quedó como ${status ?? "borrador"}`));
    }
    return data.id;
  }

  async status(flowId: string): Promise<string | null> {
    const creds = await this.requireWaba();
    const res = await fetch(`https://graph.facebook.com/${creds.version}/${encodeURIComponent(flowId)}?fields=status`, {
      headers: { Authorization: `Bearer ${creds.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as { status?: string };
    return res.ok ? (data.status ?? null) : null;
  }

  /** Solo los borradores se pueden borrar; que falle no cambia nada para quien crea la plantilla. */
  private async removeDraft(flowId: string): Promise<void> {
    try {
      const creds = await this.requireWaba();
      await fetch(`https://graph.facebook.com/${creds.version}/${encodeURIComponent(flowId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${creds.token}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      this.logger.warn(`No se pudo borrar el borrador del formulario ${flowId}: ${(e as Error).message}`);
    }
  }

  private async requireWaba() {
    const creds = await this.connection.resolveWabaCreds();
    if (!creds) {
      throw new BadRequestException(
        "No hay una cuenta de WhatsApp Business conectada. Conecta un número en Ajustes › WhatsApp.",
      );
    }
    return creds;
  }
}
