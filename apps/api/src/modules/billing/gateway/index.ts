import { env } from "../../../common/utils/env";
import { publicApiBase } from "../../../common/utils/public-api-base";
import type { BillingGateway } from "./billing-gateway";
import { FakeGateway } from "./fake.gateway";
import { FlowGateway } from "./flow.gateway";

export * from "./billing-gateway";

const FLOW_SANDBOX = "https://sandbox.flow.cl/api";

/**
 * La pasarela configurada en el servidor, o null si no hay ninguna (entonces
 * Ajustes › Plan sigue como antes: escribir para cambiar de plan).
 *
 * - `BILLING_GATEWAY=flow` con `BILLING_FLOW_API_KEY` y `BILLING_FLOW_SECRET_KEY`;
 *   `BILLING_FLOW_API_URL` elige pruebas (por omisión) o producción.
 * - `BILLING_GATEWAY=fake`: la simulada, que nunca cobra.
 */
export function createGateway(): BillingGateway | null {
  const which = env("BILLING_GATEWAY");
  if (which === "fake") return new FakeGateway(`${publicApiBase() ?? "http://localhost:3001"}/api/v1/billing/gateway/fake`);
  if (which === "flow") {
    const apiKey = env("BILLING_FLOW_API_KEY");
    const secretKey = env("BILLING_FLOW_SECRET_KEY");
    if (!apiKey || !secretKey) return null;
    return new FlowGateway({ apiKey, secretKey, apiUrl: env("BILLING_FLOW_API_URL") ?? FLOW_SANDBOX });
  }
  return null;
}
