"use client";
import { useSyncExternalStore } from "react";
import * as C from "@sl/contracts";
const event = "stock-center-navigation";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(event, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(event, listener);
  };
}
// A History API é integrada ao App Router do Next 16. Não grava nomes de pessoas ou dados de sessão.
export function useStockLocation() {
  const location = useSyncExternalStore(
    subscribe,
    () => window.location.pathname + window.location.search,
    () => "",
  );
  const [pathname = "", search = ""] = location.split("?");
  const params = new URLSearchParams(search);
  function update(values: Record<string, string | undefined>, replace = false) {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const url = `${window.location.pathname}${next.size ? `?${next}` : ""}${window.location.hash}`;
    window.history[replace ? "replaceState" : "pushState"](null, "", url);
    window.dispatchEvent(new Event(event));
  }
  return { pathname, params, update };
}
export function validId(value: string | null) {
  return C.UuidSchema.safeParse(value).success ? value! : undefined;
}
export const toggleValue = (values: string[], value: string) =>
  (values.includes(value) ? values.filter((v) => v !== value) : [...values, value]).join(",");
