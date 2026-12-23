"use client";
import { useMemo, useSyncExternalStore } from "react";
import type { Opened } from "./use-conference";

/**
 * O que a pessoa preencheu e a API ainda não guardou (sem conexão, conflito com outra tela). Fica só na memória desta aba,
 * nunca no armazenamento do navegador: a nota tem fornecedor e valores. Sair da tela pelo menu não perde; recarregar ou
 * fechar a aba pergunta antes.
 */
export interface Unsaved {
  /** Rede, pessoa e unidade. */
  owner: string;
  /** O id na API ou, sem ele, a chave da tela. */
  key: string;
  opened: Omit<Opened, "key" | "local">;
}

const none: readonly Unsaved[] = [];
let entries = none;
const listeners = new Set<() => void>();
const warn = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = true;
};
function put(next: readonly Unsaved[]) {
  entries = next;
  if (next.length) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
  listeners.forEach((listener) => listener());
}
export const keep = (entry: Unsaved) => put([...entries.filter((e) => e.key !== entry.key), entry]);
export function forget(key: string) {
  if (entries.some((e) => e.key === key)) put(entries.filter((e) => e.key !== key));
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export function useUnsaved(owner: string): Unsaved[] {
  const all = useSyncExternalStore(
    subscribe,
    () => entries,
    () => none,
  );
  return useMemo(() => all.filter((e) => e.owner === owner), [all, owner]);
}
