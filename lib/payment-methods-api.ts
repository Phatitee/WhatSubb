// Client calls for /api/v1/payment-methods. Labels and digits stay out of URLs and logs.
import { isPaymentColor, isPaymentKind, type PaymentMethod, type PaymentMethodInput } from "./payment-methods";
import { api, ApiError } from "./tracker-api";

function isMethod(value: unknown): value is PaymentMethod {
  const m = value as Partial<PaymentMethod> | null;
  return (
    !!m &&
    typeof m.id === "string" &&
    typeof m.label === "string" &&
    (m.issuer === null || typeof m.issuer === "string") &&
    (m.last4 === null || typeof m.last4 === "string") &&
    isPaymentKind(m.kind) &&
    isPaymentColor(m.color) &&
    typeof m.version === "number"
  );
}

async function one(response: Response): Promise<PaymentMethod> {
  const data = (await response.json()) as unknown;
  if (!isMethod(data)) throw new Error("Invalid payment method");
  return data;
}

let supported = true;

/** False once the API answered that it does not know payment methods yet. */
export const paymentMethodsSupported = () => supported;

export const paymentMethodsApi = {
  async list(): Promise<PaymentMethod[]> {
    let response: Response;
    try {
      response = await api("/payment-methods");
    } catch (e) {
      // The API is released on its own. Until it knows payment methods, the app leaves them out.
      if (e instanceof ApiError && e.status === 404) {
        supported = false;
        return [];
      }
      throw e;
    }
    supported = true;
    const data = (await response.json()) as unknown;
    if (!Array.isArray(data) || !data.every(isMethod)) throw new Error("Invalid payment methods");
    return data;
  },
  async create(input: PaymentMethodInput): Promise<PaymentMethod> {
    return one(await api("/payment-methods", "POST", input));
  },
  async update(method: PaymentMethod, input: PaymentMethodInput): Promise<PaymentMethod> {
    return one(await api(`/payment-methods/${method.id}`, "PATCH", input, method.version));
  },
  async remove(method: PaymentMethod): Promise<void> {
    await api(`/payment-methods/${method.id}`, "DELETE", undefined, method.version);
  },
};
