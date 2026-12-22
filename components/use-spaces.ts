"use client";
import type { BillSpace } from "../lib/spaces";
import { spacesApi } from "../lib/spaces-api";
import { createAccountList, useAccountList } from "./use-account-list";

const SPACES_CHANGED_EVENT = "whatsubb:spaces-changed";
const source = createAccountList<BillSpace>(SPACES_CHANGED_EVENT, spacesApi.list);

/** Replaces or adds one space in the shared copy and tells every view. */
export const storeSpace = (space: BillSpace) => source.store(space);
export const forgetSpace = (id: string) => source.forget(id);

/** Asks again after the server refused a space, so an archived one leaves every list. */
export function reloadSpaces() {
  void source.load(true).then(
    () => window.dispatchEvent(new Event(SPACES_CHANGED_EVENT)),
    () => {},
  );
}

export function useSpaces(enabled = true) {
  const { items, ...state } = useAccountList(source, SPACES_CHANGED_EVENT, enabled);
  return { spaces: items, ...state };
}
