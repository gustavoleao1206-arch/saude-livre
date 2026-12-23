"use client";
import { BadgeCheck, Check, Clock3, FlaskConical, SearchCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { groupLabel, isTrial } from "./model";

type Group = C.OfficialRecordGroup;
interface Card {
  icon: LucideIcon;
  label: string;
  hint: string;
  /** Para a área estreita, onde a frase inteira não cabe. */
  short: string;
  /** Só quando há dose no grupo: sem movimento, o cartão fica neutro. */
  color: string;
}
const CARDS: Record<Group, Omit<Card, "label">> = {
  action: {
    icon: TriangleAlert,
    hint: "Corrigir dados ou analisar uma recusa",
    short: "Corrigir ou analisar",
    color: "bg-warning-soft text-warning",
  },
  processing: {
    icon: Clock3,
    hint: "Acompanhar a fila e as tentativas",
    short: "Fila e tentativas",
    color: "bg-info-soft text-info",
  },
  review: {
    icon: SearchCheck,
    hint: "Verificar se houve aceite",
    short: "Houve aceite?",
    color: "bg-info-soft text-info",
  },
  confirmed: {
    icon: BadgeCheck,
    hint: "Consultar registros aceitos pela RNDS em produção",
    short: "Aceitos em produção",
    color: "bg-success-soft text-success",
  },
};
/** Fora da produção, o aceite não é oficial: outro ícone, sem verde e com o nome certo. */
const cardOf = (group: Group, environment: C.OfficialRecordEnvironment | null): Card => ({
  label: groupLabel(group, environment),
  ...(group === "confirmed" && isTrial(environment)
    ? {
        icon: FlaskConical,
        hint: "Sem valor de confirmação oficial",
        short: "Sem valor oficial",
        color: "bg-muted text-muted-foreground",
      }
    : CARDS[group]),
});

/** Os quatro totais da fila, que também filtram a lista. Repetir o clique desfaz. */
export function GroupCards({
  counts,
  environment,
  selected,
  failed,
  onSelect,
}: {
  /** Ausente enquanto não há número lido: o lugar fica reservado, sem mostrar zero. */
  counts: C.OfficialRecordOverview["counts"] | undefined;
  environment: C.OfficialRecordEnvironment | null;
  selected: Group | null;
  failed: boolean;
  onSelect: (group: Group | null) => void;
}) {
  return (
    <section
      aria-label="Aplicações por situação do envio"
      className="grid grid-cols-2 gap-2 @2xl:gap-3 @5xl:grid-cols-4"
    >
      {C.OFFICIAL_RECORD_GROUPS.map((group) => {
        const card = cardOf(group, environment);
        const value = counts?.[group];
        const on = selected === group;
        const Icon = on ? Check : card.icon;
        return (
          <button
            key={group}
            type="button"
            aria-pressed={on}
            onClick={() => onSelect(on ? null : group)}
            // Estreito: número e ícone em cima, texto embaixo. Largo: tudo numa linha, com a descrição por baixo.
            className={cn(
              "grid min-w-0 grid-cols-[1fr_auto] content-start items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3 text-left transition-colors outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none @2xl:grid-cols-[auto_1fr_auto] @2xl:px-4",
              on && "border-primary bg-info-soft ring-1 ring-primary",
            )}
          >
            <strong className="text-[28px] leading-9 font-semibold tracking-tight tabular-nums @2xl:order-3">
              {value !== undefined ? (
                value.toLocaleString("pt-BR")
              ) : failed ? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">Não disponível.</span>
                </>
              ) : (
                <span className="inline-block h-6 w-10 animate-pulse rounded bg-muted align-middle motion-reduce:animate-none">
                  <span className="sr-only">Carregando…</span>
                </span>
              )}
            </strong>
            <span
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-lg @2xl:order-1",
                on ? "bg-primary text-primary-foreground" : value ? card.color : "bg-muted text-muted-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
            </span>
            <span className="col-span-full text-sm leading-5 font-semibold @2xl:order-2 @2xl:col-span-1 @2xl:text-base">
              {card.label}
            </span>
            <span className="col-span-full text-sm leading-5 text-muted-foreground @2xl:order-4">
              <span className="@2xl:hidden">{card.short}</span>
              <span className="hidden @2xl:inline">{card.hint}</span>
            </span>
          </button>
        );
      })}
    </section>
  );
}
