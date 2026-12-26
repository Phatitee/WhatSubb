"use client";
import type { PaymentMethod } from "../lib/payment-methods";
import { paymentMethodsApi, paymentMethodsSupported } from "../lib/payment-methods-api";
import { createAccountList, useAccountList } from "./use-account-list";

const CHANGED_EVENT = "whatsubb:payment-methods-changed";
const source = createAccountList<PaymentMethod>(CHANGED_EVENT, paymentMethodsApi.list);

export const storePaymentMethod = (method: PaymentMethod) => source.store(method);
export const forgetPaymentMethod = (id: string) => source.forget(id);

/** Asks again after the server refused a method, so a deleted one leaves every list. */
export function reloadPaymentMethods() {
  void source.load(true).then(
    () => window.dispatchEvent(new Event(CHANGED_EVENT)),
    () => {},
  );
}

export function usePaymentMethods(enabled = true) {
  const { items, ...state } = useAccountList(source, CHANGED_EVENT, enabled);
  /** `available` is false while the first answer is on its way and with an API that has no methods. */
  return { methods: items, available: items !== null && paymentMethodsSupported(), ...state };
}
