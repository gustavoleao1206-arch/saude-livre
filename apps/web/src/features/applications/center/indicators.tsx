"use client";
import Link from "next/link";
import { useCallback } from "react";
import { cn } from "cn";
import { Problem, type Tone } from "@/features/finance/workspace/ui";
import { useLoad } from "@/features/purchases/shared";
import { OFFICIAL_HREF, useOfficialPending } from "./official";
import { useCenter } from "./shared";
import { type CenterView, useCenterScope, useCenterUrl } from "./url";

/** Os totais da unidade, ou de todas. Um só carregamento serve os indicadores e a visão geral. `on` falso: nada é pedido. */
export function useSummary(on = true) {
  const { api } = useCenter();
  const { unitId } = useCenterScope();
  const state = useLoad(useCallback(async () => (on ? api.summary({ unitId }) : undefined), [on, api, unitId]));
  const official = useOfficialPending(on);
  return {
    ...state,
    official,
    reload: () => {
      state.reload();
      official.reload();
    },
  };
}
export type SummaryState = ReturnType<typeof useSummary>;

const accents: Record<Tone, string> = {
  danger: "before:bg-danger",
  warning: "before:bg-warning",
  success: "before:bg-success",
  info: "before:bg-info",
  neutral: "before:bg-border",
};
const box =
  "relative flex min-w-0 flex-col items-start justify-start overflow-hidden rounded-xl border bg-card px-3 py-2.5 text-left outline-none transition-colors before:absolute before:inset-y-0 before:left-0 before:w-1 hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring sm:px-4";

/** Cada número abre a lista que ele conta, com o mesmo critério, período e unidade. */
export function Indicators({ state, active }: { state: SummaryState; active?: "waiting" | "paid" }) {
  const scope = useCenterScope();
  const { go } = useCenterUrl();
  const d = state.data;
  if (!d)
    return state.error ? (
      <Problem state={state} />
    ) : (
      <div role="status" className="grid grid-cols-2 gap-2 sm:gap-3 @3xl:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
        <span className="sr-only">Carregando os indicadores…</span>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="h-[5.25rem] animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
        ))}
      </div>
    );
  const open = (view: CenterView, values: Record<string, string>) => () => go(view, values);
  const { waiting, appliedToday, paidNotApplied, overdue } = d.indicators;
  const items: {
    key: string;
    label: string;
    value: number;
    period: string;
    tone: Tone;
    pressed?: boolean;
    onSelect: () => void;
  }[] = [
    {
      key: "waiting",
      label: "Aguardando agora",
      value: waiting,
      period: "Hoje",
      tone: waiting ? "warning" : "neutral",
      pressed: active === "waiting",
      onSelect: open("sala", { periodo: "all", foco: "waiting" }),
    },
    ...(appliedToday === null
      ? []
      : [
          {
            key: "applied",
            label: "Aplicadas hoje",
            value: appliedToday,
            period: "Hoje",
            tone: (appliedToday ? "success" : "neutral") as Tone,
            onSelect: open("historico", { periodo: "hoje" }),
          },
        ]),
    ...(paidNotApplied === null
      ? []
      : [
          {
            key: "paid",
            label: "Pagas sem aplicação",
            value: paidNotApplied,
            period: "Todas as datas",
            tone: (paidNotApplied ? "info" : "neutral") as Tone,
            pressed: active === "paid",
            onSelect: open("sala", { periodo: "all", pagamento: "paid" }),
          },
        ]),
    {
      key: "overdue",
      label: "Retornos em atraso",
      value: overdue,
      period: "Até ontem",
      tone: overdue ? "danger" : "neutral",
      onSelect: open("retornos", { ver: "overdue" }),
    },
  ];
  const official = state.official.data;
  return (
    <section
      aria-label="Indicadores"
      className="grid grid-cols-2 gap-2 sm:gap-3 @3xl:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]"
    >
      {items.map((m) => (
        <button
          key={m.key}
          type="button"
          aria-pressed={m.pressed ?? undefined}
          onClick={m.onSelect}
          className={cn(box, accents[m.tone], m.pressed && "border-primary ring-1 ring-primary")}
        >
          <Content label={m.label} value={m.value.toLocaleString("pt-BR")} hint={`${m.period} · ${scope.label}`} />
        </button>
      ))}
      {state.official.allowed && official && (
        // A fila do DataSUS é da unidade ativa, mesmo na visão de todas.
        <Link
          href={OFFICIAL_HREF}
          className={cn(box, accents[official.errors ? "danger" : official.pending ? "warning" : "neutral"])}
        >
          <Content
            label="Pendências DataSUS"
            value={official.pending.toLocaleString("pt-BR")}
            hint={`${official.off ? "Envio desligado" : official.errors ? `${official.errors.toLocaleString("pt-BR")} com erro` : "Sem confirmação"} · ${scope.activeName}`}
          />
        </Link>
      )}
      {state.official.allowed && !official && (
        <Link href={OFFICIAL_HREF} className={cn(box, accents.neutral)}>
          <Content
            label="Pendências DataSUS"
            value="–"
            hint={state.official.error ? "Contagem fora do ar. Abra os envios." : "Carregando…"}
          />
        </Link>
      )}
    </section>
  );
}
function Content({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <>
      <span className="block text-[13px] leading-snug font-medium text-muted-foreground">{label}</span>
      <strong className="mt-0.5 block text-xl leading-7 tracking-tight tabular-nums">{value}</strong>
      <span className="block text-xs text-muted-foreground">{hint}</span>
    </>
  );
}
