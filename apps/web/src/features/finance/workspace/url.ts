"use client";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";

const event = "finance-navigation";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(event, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(event, listener);
  };
}
/**
 * Os filtros da tela no endereço, para voltar, recarregar e abrir por um atalho. A History API é integrada ao App Router do
 * Next 16. Texto digitado nunca entra aqui: pode ser o nome de uma pessoa.
 */
export function useFinanceUrl() {
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => "",
  );
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const update = useCallback((values: Record<string, string | null | undefined>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${next.size ? `?${next}` : ""}${window.location.hash}`,
    );
    window.dispatchEvent(new Event(event));
  }, []);
  return { params, update };
}
export const validId = (value: string | null) => (C.UuidSchema.safeParse(value).success ? value! : null);
export const validDate = (value: string | null) => (C.IsoDateSchema.safeParse(value).success ? value! : null);
export const oneOf = <T extends string>(values: readonly T[], value: string | null): T | null =>
  values.includes(value as T) ? (value as T) : null;

const memory = new Map<string, unknown>();
/**
 * O texto da busca volta como estava quando a pessoa abre uma conta e retorna. Fica só na memória da página: nem no
 * endereço nem no armazenamento do navegador, e some ao recarregar ou sair.
 */
export function useRemembered(name: string) {
  const s = useSession();
  const key = [s.tenant.id, s.user.id, s.activeUnitId, name].join(":");
  const [value, setValue] = useState(() => (memory.get(key) as string | undefined) ?? "");
  return [
    value,
    useCallback(
      (next: string) => {
        memory.set(key, next);
        setValue(next);
      },
      [key],
    ),
  ] as const;
}
/** Esquece o texto guardado: quem chega por um aviso vê tudo o que o aviso contou, sem a busca da última visita. */
export function forgetRemembered(name: string) {
  for (const key of [...memory.keys()]) if (key.endsWith(`:${name}`)) memory.delete(key);
}

/**
 * Consultar só a unidade ativa ou o consolidado das unidades em que a pessoa lê o Financeiro. A unidade se troca no seletor
 * do topo do sistema; aqui só se escolhe ver uma ou todas. Lançar exige sempre uma unidade.
 */
export function useFinanceScope() {
  const s = useSession();
  const { params, update } = useFinanceUrl();
  const units = s.units.filter((u) => s.networkPermissions.includes("finance.read") || u.id === s.activeUnitId);
  const network = s.networkPermissions.includes("finance.read") && units.length > 1;
  const all = network && params.get("escopo") === "rede";
  const active = s.units.find((u) => u.id === s.activeUnitId);
  return {
    network,
    all,
    /** O filtro das consultas: nulo no consolidado. */
    unitId: all ? null : s.activeUnitId!,
    label: all ? "Todas as unidades" : (active?.name ?? ""),
    timezone: active?.timezone ?? "America/Maceio",
    setAll: (value: boolean) => update({ escopo: value ? "rede" : null }),
    /** Leva a mesma escolha para outra tela do Financeiro. */
    href: (path: string) => (all ? `${path}${path.includes("?") ? "&" : "?"}escopo=rede` : path),
  };
}
