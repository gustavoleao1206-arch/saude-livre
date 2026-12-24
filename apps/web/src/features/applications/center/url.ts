"use client";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import * as C from "@sl/contracts";
import { useDebounced } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { useRoomView } from "../room/rollout";

export { oneOf, validDate, validId } from "@/features/finance/workspace/url";

export const CENTER_PATH = "/aplicacoes";
export const CENTER_VIEWS = ["visao", "sala", "retornos", "carteira", "pendentes", "reacoes", "historico"] as const;
export type CenterView = (typeof CENTER_VIEWS)[number];

const event = "vaccination-center-navigation";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(event, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(event, listener);
  };
}
/** O endereço que a guarda do que não foi gravado segura: enquanto ela vale, o "voltar" não muda o que está na tela. */
let held: string | null = null;
export const holdAddress = (search: string | null) => void (held = search);

/** O navegador leva um instante para desfazer um passo do histórico. Quem muda o endereço nesse meio-tempo espera. */
let stepping = false;
const afterStep: (() => void)[] = [];
export function dropStep() {
  if (stepping) return;
  stepping = true;
  const done = () => {
    window.removeEventListener("popstate", done);
    clearTimeout(limit);
    stepping = false;
    afterStep.splice(0).forEach((run) => run());
  };
  const limit = setTimeout(done, 1_000);
  window.addEventListener("popstate", done);
  window.history.back();
}
const whenSettled = (run: () => void) => (stepping ? void afterStep.push(run) : run());

type Values = Record<string, string | null | undefined>;
const withValues = (params: URLSearchParams, values: Values) => {
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
};
const addressOf = (params: URLSearchParams) => `${CENTER_PATH}${params.size ? `?${params}` : ""}`;
/** O endereço de uma visão, com os filtros dela. */
export const viewHref = (view: CenterView, values: Values = {}) =>
  addressOf(withValues(new URLSearchParams({ aba: view }), values));

/**
 * A visão, os filtros e o que está aberto ficam no endereço, para voltar, recarregar e abrir por um atalho. Só entram
 * identificadores, datas e opções: o texto da busca nunca, porque pode ser o nome de uma pessoa.
 */
export function useCenterUrl() {
  const search = useSyncExternalStore(
    subscribe,
    () => held ?? window.location.search,
    () => "",
  );
  const params = useMemo(() => new URLSearchParams(search), [search]);
  /** Muda os filtros no mesmo lugar do histórico do navegador. */
  const update = useCallback((values: Values) => {
    whenSettled(() => {
      const next = withValues(new URLSearchParams(window.location.search), values);
      held = null;
      window.history.replaceState(null, "", addressOf(next));
      window.dispatchEvent(new Event(event));
    });
  }, []);
  /** Vai para outra visão: o "voltar" do navegador traz a anterior, com os filtros dela. */
  const go = useCallback((view: CenterView, values: Values = {}) => {
    whenSettled(() => {
      const all = new URLSearchParams(window.location.search).get("escopo");
      // Um atalho com filtros abre a lista que ele conta: a busca que ficou naquela visão não entra na conta.
      if (Object.values(values).some(Boolean)) forgetSearch(view);
      held = null;
      window.history.pushState(null, "", viewHref(view, { escopo: all, ...values }));
      window.dispatchEvent(new Event(event));
      window.scrollTo?.({ top: 0 });
    });
  }, []);
  return { params, update, go };
}

// ---------------------------------------------------------------- a busca de cada visão

const typedTexts = new Map<string, string>();
const typedListeners = new Set<() => void>();
const setText = (key: string, value: string) => {
  if (value) typedTexts.set(key, value);
  else typedTexts.delete(key);
  typedListeners.forEach((listener) => listener());
};
function forgetSearch(view: CenterView) {
  for (const key of [...typedTexts.keys()]) if (key.endsWith(`:${view}`)) setText(key, "");
}
const listenText = (listener: () => void) => {
  typedListeners.add(listener);
  return () => void typedListeners.delete(listener);
};
/**
 * O texto da busca volta como estava quando a pessoa sai da visão e retorna. Fica só na memória da página, porque pode ser
 * um nome: nem no endereço nem no armazenamento do navegador. Apagar vale na hora; digitar espera a pausa.
 */
export function useSearch(view: CenterView) {
  const s = useSession();
  const key = [s.tenant.id, s.user.id, s.activeUnitId, view].join(":");
  const typed = useSyncExternalStore(
    listenText,
    () => typedTexts.get(key) ?? "",
    () => "",
  );
  const now = typed.trim();
  const settled = useDebounced(now, 350);
  const [entered, setEntered] = useState("");
  return {
    typed,
    setTyped: useCallback((next: string) => setText(key, next), [key]),
    search: !now ? "" : entered === now ? now : settled,
    /** Enter: procura na hora, sem esperar a pausa. */
    submit: () => setEntered(now),
  };
}

/**
 * Uma unidade ou todas as que a pessoa pode ver. O consolidado é só consulta: conferir e registrar exigem a unidade de
 * execução ativa.
 */
export function useCenterScope() {
  const s = useSession();
  const { params, update } = useCenterUrl();
  const room = useRoomView().enabled;
  const active = s.units.find((u) => u.id === s.activeUnitId);
  const many = s.units.length > 1;
  const network = many && params.get("escopo") === "rede";
  /** (ADR-0074) Outra unidade autorizada, só para consulta: a unidade de execução continua sendo a ativa. */
  const other =
    room && many ? s.units.find((u) => u.id === params.get("escopo") && u.id !== s.activeUnitId) : undefined;
  return {
    many,
    /** Fora da unidade ativa: só consulta, e cada linha diz de que unidade é. */
    all: network || !!other,
    network,
    other: other ?? null,
    /** O filtro das consultas: nulo no consolidado. */
    unitId: network ? null : (other?.id ?? s.activeUnitId!),
    label: network ? "Todas as unidades" : (other?.name ?? active?.name ?? ""),
    activeName: active?.name ?? "",
    timezone: (other ?? active)?.timezone ?? "America/Maceio",
    setAll: (value: boolean) => update({ escopo: value ? "rede" : null }),
    /** `null`: a unidade ativa. `rede`: todas. */
    setScope: (value: string | null) => update({ escopo: value === s.activeUnitId ? null : value }),
  };
}
export const zoneOf = (session: C.SessionContext, unitId: string) =>
  session.units.find((u) => u.id === unitId)?.timezone ??
  session.units.find((u) => u.id === session.activeUnitId)?.timezone ??
  "America/Maceio";
