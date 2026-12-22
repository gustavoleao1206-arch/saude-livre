"use client";
import { useSyncExternalStore } from "react";

function subscribe(notify: () => void) {
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", notify);
  viewport?.addEventListener("scroll", notify);
  return () => {
    viewport?.removeEventListener("resize", notify);
    viewport?.removeEventListener("scroll", notify);
  };
}
/** Quanto o teclado do celular cobre da página. Abaixo de 120 px é barra do navegador ou zoom, não teclado. */
export function keyboardInset(): number {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale > 1.05) return 0;
  const covered = Math.round(window.innerHeight - viewport.height - viewport.offsetTop);
  return covered > 120 ? covered : 0;
}
/** (ADR-0065) As ações sobem junto com o teclado do celular em vez de ficar atrás dele. */
export const useKeyboardInset = () => useSyncExternalStore(subscribe, keyboardInset, () => 0);
