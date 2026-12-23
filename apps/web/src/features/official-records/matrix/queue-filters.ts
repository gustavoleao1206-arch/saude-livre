"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { shortDate, type Applied } from "@/features/finance/workspace/ui";
import { oneOf, useFinanceUrl, useRemembered, validDate, validId } from "@/features/finance/workspace/url";
import { useDebounced } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { groupLabel } from "./model";

/** Os mesmos nomes da tela anterior: o sino, a Central, as vendas e os atalhos salvos continuam valendo. */
export const GROUP_PARAMS = {
  action: "acao",
  processing: "processamento",
  review: "conferencia",
  confirmed: "confirmados",
} as const satisfies Record<C.OfficialRecordGroup, string>;
export const PERIODS = [
  ["", "Todas as datas"],
  ["hoje", "Hoje"],
  ["7", "Últimos 7 dias"],
  ["30", "Últimos 30 dias"],
  ["datas", "Escolher datas"],
] as const;

/** O dia no fuso da unidade, `back` dias atrás. */
const day = (timeZone: string, back = 0) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date(Date.now() - back * 86_400_000));

/**
 * O recorte da fila. No endereço, só códigos e ids; o texto da busca, que pode ser o nome de alguém, fica na memória da
 * página. A origem da aplicação filtra as linhas e os totais: não troca a unidade ativa, a credencial nem o destino.
 */
export function useQueueFilters() {
  const session = useSession();
  const { params, update } = useFinanceUrl();
  const [search, setSearch] = useRemembered("envio-datasus");
  const settled = useDebounced(search).trim();
  const [picked, setPicked] = useState<readonly string[]>([]);

  const active = session.units.find((u) => u.id === session.activeUnitId)!;
  const network = session.networkPermissions.includes("applications.read") && session.units.length > 1;
  const all = network && params.get("escopo") === "rede";
  // Indicador, situação e prazo são três jeitos de olhar as mesmas doses: vale um por vez, e o número é o de linhas.
  const state = oneOf(C.OFFICIAL_RECORD_STATES, params.get("situacao"));
  const group = state ? null : (C.OFFICIAL_RECORD_GROUPS.find((g) => GROUP_PARAMS[g] === params.get("grupo")) ?? null);
  const wanted = oneOf(["atrasadas", "perto"] as const, params.get("prazo"));
  const due: "late" | "soon" | null = state || group || !wanted ? null : wanted === "atrasadas" ? "late" : "soon";
  const period = oneOf(["hoje", "7", "30", "datas"] as const, params.get("periodo")) ?? "";
  const custom = period === "datas";
  const from = custom
    ? validDate(params.get("de"))
    : period && day(active.timezone, period === "hoje" ? 0 : Number(period) - 1);
  const to = custom ? validDate(params.get("ate")) : null;
  const badRange = !!from && !!to && from > to;
  const vaccineId = validId(params.get("vacina"));
  const vaccinatorId = validId(params.get("profissional"));
  const unitId = all ? undefined : active.id;
  const query = settled.length >= 2 ? settled : undefined;

  /** O mesmo recorte para os totais e para a lista: os números sempre batem com as linhas. */
  const filter = useCallback(
    (): C.OfficialRecordOverviewRequest => ({
      ...(unitId ? { unitId } : {}),
      ...(query ? { search: query } : {}),
      ...(vaccineId ? { vaccineId } : {}),
      ...(vaccinatorId ? { vaccinatorId } : {}),
      ...(from && !badRange ? { from } : {}),
      ...(to && !badRange ? { to } : {}),
    }),
    [unitId, query, vaccineId, vaccinatorId, from, to, badRange],
  );
  const change = (values: Record<string, string | null>) => {
    setPicked([]);
    update(values);
  };
  const periodLabel = custom
    ? from || to
      ? [from && `de ${shortDate(from)}`, to && `até ${shortDate(to)}`].filter(Boolean).join(" ")
      : "datas a escolher"
    : PERIODS.find(([k]) => k === period)![1];

  return {
    active,
    network,
    all,
    state,
    group,
    due,
    period,
    custom,
    from,
    to,
    badRange,
    periodLabel,
    vaccineId,
    vaccinatorId,
    search,
    query,
    filter,
    change,
    /** Abre e fecha painéis sem mexer no recorte nem na seleção. */
    show: update,
    opened: validId(params.get("dose")),
    pendings: params.get("ver") === "pendencias",
    picked,
    setPicked,
    type: (value: string) => {
      setPicked([]);
      setSearch(value);
    },
    look: (by: "grupo" | "situacao" | "prazo", value: string | null) =>
      change({ grupo: null, situacao: null, prazo: null, [by]: value }),
    clear: () => {
      setSearch("");
      change({
        grupo: null,
        situacao: null,
        prazo: null,
        periodo: null,
        de: null,
        ate: null,
        vacina: null,
        profissional: null,
        escopo: null,
      });
    },
  };
}
export type QueueFilters = ReturnType<typeof useQueueFilters>;

/** Cada filtro em uso, com o próprio jeito de sair. */
export function appliedFilters(f: QueueFilters, options: C.OfficialRecordOverview | undefined): Applied[] {
  const name = (list: readonly { id: string; name: string }[] | undefined, id: string, fallback: string) =>
    list?.find((v) => v.id === id)?.name ?? fallback;
  return [
    f.query && { key: "busca", label: `Busca: ${f.query}`, onRemove: () => f.type("") },
    f.group && {
      key: "grupo",
      label: groupLabel(f.group, options?.environment ?? null),
      onRemove: () => f.change({ grupo: null }),
    },
    f.state && {
      key: "situacao",
      label: C.OFFICIAL_RECORD_STATE_LABELS[f.state],
      onRemove: () => f.change({ situacao: null }),
    },
    f.due && {
      key: "prazo",
      label: f.due === "late" ? "Atrasadas" : "Perto do prazo",
      onRemove: () => f.change({ prazo: null }),
    },
    f.period && {
      key: "periodo",
      label: f.custom ? `Aplicação ${f.periodLabel}` : f.periodLabel,
      onRemove: () => f.change({ periodo: null, de: null, ate: null }),
    },
    f.vaccineId && {
      key: "vacina",
      label: name(options?.vaccines, f.vaccineId, "Uma vacina"),
      onRemove: () => f.change({ vacina: null }),
    },
    f.vaccinatorId && {
      key: "profissional",
      label: name(options?.vaccinators, f.vaccinatorId, "Um profissional"),
      onRemove: () => f.change({ profissional: null }),
    },
    f.all && {
      key: "origem",
      label: "Origem: todas as unidades",
      onRemove: () => f.change({ escopo: null }),
    },
  ].filter((a): a is Applied => !!a);
}
