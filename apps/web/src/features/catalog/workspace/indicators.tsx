"use client";
import {
  Boxes,
  CircleAlert,
  ClipboardList,
  Link2Off,
  PackageX,
  Syringe,
  Tag,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type * as C from "@sl/contracts";
import { focusClass, plural } from "./common";

interface Card {
  key: C.CatalogIndicatorKey;
  label: string;
  icon: LucideIcon;
  value: number | null;
  detail: string;
  source?: C.CatalogSource;
}
const join = (...parts: (string | false)[]) => parts.filter(Boolean).join(" · ");

/**
 * Os seis indicadores da Gestão (ADR-0060 §2.7). Cada um abre a lista com o filtro dele, e o número é o tamanho dessa
 * lista. Uma vacina pode estar em mais de um, então os números não se somam.
 */
export function Indicators({
  data,
  unitName,
  contract,
  open,
  onOpen,
  onRetry,
}: {
  data: C.CatalogIndicators | undefined;
  unitName: string;
  /** Com um contrato escolhido, o preço contado é o combinado nele. */
  contract: boolean;
  open: C.CatalogIndicatorKey | null;
  onOpen: (key: C.CatalogIndicatorKey) => void;
  onRetry: () => void;
}) {
  const cards: Card[] = data
    ? [
        {
          key: "registered",
          label: "Vacinas cadastradas",
          icon: Syringe,
          value: data.registered.total,
          detail: `${plural(data.registered.active, "ativa", "ativas")} · ${plural(data.registered.inactive, "desativada", "desativadas")}`,
        },
        {
          key: "inStock",
          label: "Com estoque disponível",
          icon: Boxes,
          value: data.inStock,
          detail: unitName,
          source: "stock",
        },
        {
          key: "withoutActivePresentation",
          label: "Sem apresentação ativa",
          icon: PackageX,
          value: data.withoutActivePresentation.total,
          detail: join(
            `${data.withoutActivePresentation.none} sem nenhuma`,
            `${data.withoutActivePresentation.inactive} com todas desativadas`,
          ),
        },
        {
          key: "integration",
          label: "Pendências de integração",
          icon: Link2Off,
          value: data.integration.total,
          detail:
            join(
              data.integration.sipniMissing > 0 && `${data.integration.sipniMissing} sem SI-PNI`,
              data.integration.manufacturerMissing > 0 && `${data.integration.manufacturerMissing} sem fabricante`,
              !!data.integration.deliveryFailed && `${data.integration.deliveryFailed} com erro de envio`,
            ) || "Nada pendente",
          source: "deliveries",
        },
        {
          key: "withoutPrice",
          label: contract ? "Fora do contrato" : "Sem preço definido",
          icon: Tag,
          value: data.withoutPrice,
          detail: unitName,
          source: "prices",
        },
        {
          key: "incomplete",
          label: "Cadastros incompletos",
          icon: ClipboardList,
          value: data.incomplete.total,
          detail:
            join(
              data.incomplete.withoutPresentation > 0 && `${data.incomplete.withoutPresentation} sem apresentação`,
              data.incomplete.ncmMissing > 0 && `${data.incomplete.ncmMissing} sem NCM`,
            ) || "Nada pendente",
        },
      ]
    : [];
  return (
    <section aria-label="Indicadores do catálogo">
      <ul className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 md:grid md:grid-cols-3 md:overflow-visible xl:grid-cols-6">
        {cards.length
          ? cards.map((card) => {
              const failed = card.value === null;
              const restricted = failed && card.source && data!.sources[card.source] === "restricted";
              const warn = !failed && card.value! > 0 && !["registered", "inStock"].includes(card.key);
              const Icon = failed ? CircleAlert : warn ? TriangleAlert : card.icon;
              return (
                <li key={card.key} className="w-44 shrink-0 snap-start md:w-auto">
                  <button
                    type="button"
                    aria-pressed={open === card.key}
                    aria-describedby={`indicador-${card.key}`}
                    disabled={!!restricted}
                    onClick={() => (failed ? onRetry() : onOpen(card.key))}
                    className={`flex h-full min-h-14 w-full flex-col justify-center rounded-xl border px-3 py-1 text-left transition-colors ${focusClass} rounded-xl ${
                      open === card.key
                        ? "border-primary bg-secondary text-secondary-foreground ring-1 ring-primary"
                        : "bg-card hover:bg-muted"
                    } disabled:hover:bg-card`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon
                        aria-hidden="true"
                        className={`size-4 shrink-0 ${warn || failed ? "text-warning" : "text-link"}`}
                      />
                      <span className={`font-semibold tabular-nums ${failed ? "text-sm" : "text-lg leading-6"}`}>
                        {failed ? (restricted ? "Acesso restrito" : "Dados indisponíveis") : card.value}
                      </span>
                    </span>
                    <span className="text-xs font-medium leading-4">{card.label}</span>
                    <span
                      id={`indicador-${card.key}`}
                      className="line-clamp-2 text-[0.6875rem] leading-4 text-muted-foreground"
                      title={card.detail}
                    >
                      {failed && !restricted ? "Tentar de novo" : card.detail}
                    </span>
                  </button>
                </li>
              );
            })
          : Array.from({ length: 6 }, (_, i) => (
              <li
                key={i}
                aria-hidden="true"
                className="h-16 w-44 shrink-0 animate-pulse rounded-xl bg-muted md:w-auto"
              />
            ))}
      </ul>
    </section>
  );
}
