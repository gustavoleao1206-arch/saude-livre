"use client";
// (ADR-0062) O histórico do item num painel lateral: a lista continua atrás, com a busca, a ordem e a rolagem.
import { useCallback, useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import * as C from "@sl/contracts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { useCommerce, useLoad, allPages } from "../shared";
import { SOURCE_LABELS, dateParts, priceText, type PriceRow } from "./model";
import { LoadProblem } from "./states";

type Status = "current" | "next" | "scheduled" | "previous" | "cancelled";
const STATUS_LABELS: Record<Status, string> = {
  current: "Vigente",
  next: "Próximo",
  scheduled: "Agendado",
  previous: "Anterior",
  cancelled: "Cancelado",
};
const STATUS_TONES: Record<Status, string> = {
  current: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  next: "bg-info-soft text-info",
  scheduled: "bg-info-soft text-info",
  previous: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground line-through",
};

const same = (entry: C.SalePriceEntry, value: C.SalePriceTableValue | null) =>
  !!value &&
  entry.price === value.price &&
  Date.parse(entry.validFrom) === Date.parse(value.validFrom) &&
  (entry.unitId === null) === (value.source === "network");

/** A situação de cada linha, a partir do vigente e do próximo que a API já escolheu para esta unidade. */
function statusOf(entry: C.SalePriceEntry, row: PriceRow, now: number): Status {
  if (entry.cancelled) return "cancelled";
  if (same(entry, row.current)) return "current";
  if (same(entry, row.scheduled)) return "next";
  return Date.parse(entry.validFrom) > now ? "scheduled" : "previous";
}

export function PriceHistory({
  row,
  onClose,
  onReuse,
  onChange,
}: {
  row: PriceRow;
  onClose: () => void;
  /** Abre o formulário de preço novo com o valor e a origem desta linha. */
  onReuse: (entry: C.SalePriceEntry) => void;
  onChange: (message: string) => void;
}) {
  const { sales, unitId, timezone, network, session } = useCommerce();
  const unitName = session.units.find((u) => u.id === unitId)?.name ?? "";
  const manage = network("sales.prices.manage");
  const [origin] = useState(() =>
    typeof document === "undefined"
      ? null
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
  );
  const [remove, setRemove] = useState<C.SalePriceEntry | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const state = useLoad(
    useCallback(
      () =>
        allPages((cursor) =>
          sales.priceHistory({ unitId, itemKind: row.itemKind, itemId: row.itemId, cursor, limit: 100 }),
        ),
      [sales, unitId, row.itemKind, row.itemId],
    ),
  );
  const entries = [...(state.data ?? [])].sort(
    (a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom) || Date.parse(b.created.at) - Date.parse(a.created.at),
  );
  const when = (iso: string) => {
    const p = dateParts(iso, timezone);
    return `${p.date} às ${p.time}`;
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(event) => {
          if (origin?.isConnected) {
            event.preventDefault();
            origin.focus();
          }
        }}
      >
        <SheetHeader className="gap-1 border-b pr-12">
          <SheetTitle className="text-lg font-semibold">Histórico de {row.itemName}</SheetTitle>
          <SheetDescription>
            Unidade {unitName}. Preços desta unidade e da rede, do mais novo ao mais antigo.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-4">
          <div className="rounded-lg border bg-muted/40 p-3">
            <p className="text-xs font-medium text-muted-foreground">Preço vigente nesta unidade</p>
            {row.current ? (
              <>
                <p className="text-2xl font-semibold tabular-nums whitespace-nowrap">{priceText(row.current.price)}</p>
                <p className="text-sm text-muted-foreground">
                  {SOURCE_LABELS[row.current.source]} · desde {when(row.current.validFrom)}
                </p>
              </>
            ) : (
              <p className="text-base font-semibold">Sem preço vigente</p>
            )}
            {row.scheduled && (
              <p className="mt-2 flex items-start gap-1.5 text-sm">
                <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Muda para <strong className="whitespace-nowrap tabular-nums">{priceText(row.scheduled.price)}</strong>{" "}
                  em {when(row.scheduled.validFrom)} ({SOURCE_LABELS[row.scheduled.source].toLowerCase()}).
                </span>
              </p>
            )}
          </div>
          <LoadProblem error={state.error} reload={state.reload} what="o histórico" />
          {state.loading && !state.data && (
            <p role="status" className="text-sm text-muted-foreground">
              Carregando histórico…
            </p>
          )}
          {state.data && !entries.length && <p className="text-sm text-muted-foreground">Nenhum preço registrado.</p>}
          {entries.length > 0 && (
            <ol aria-label="Alterações de preço" className="divide-y rounded-lg border">
              {entries.map((entry) => {
                const status = statusOf(entry, row, now);
                const origin = entry.unitName ?? "Rede";
                return (
                  <li key={entry.id} className="flex items-start gap-3 p-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={`text-base font-semibold tabular-nums whitespace-nowrap ${status === "cancelled" ? "line-through" : ""}`}
                        >
                          {priceText(entry.price)}
                        </span>
                        <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_TONES[status]}`}>
                          {STATUS_LABELS[status]}
                        </span>
                      </div>
                      <p className="text-sm">
                        {origin} · {Date.parse(entry.validFrom) > now ? "começa em" : "desde"} {when(entry.validFrom)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Cadastrado por {entry.created.name} em {when(entry.created.at)}
                      </p>
                      {entry.cancelled && (
                        <p className="text-xs text-muted-foreground">
                          Cancelado por {entry.cancelled.name} em {when(entry.cancelled.at)}
                        </p>
                      )}
                    </div>
                    {manage && (
                      <RecordActions
                        label={`${row.itemName} · ${origin} · ${when(entry.validFrom)}`}
                        items={[
                          { key: "reuse", label: "Novo preço com este valor", onSelect: () => onReuse(entry) },
                          {
                            key: "delete",
                            label: "Excluir",
                            tone: "danger",
                            disabledReason: entry.cancelled
                              ? "Preço já cancelado."
                              : Date.parse(entry.validFrom) <= now
                                ? "Preço em vigor: para trocá-lo, cadastre um preço novo."
                                : null,
                            onSelect: () => setRemove(entry),
                          },
                        ]}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        {remove && (
          <DeleteDialog
            effect="cancel"
            recordName="este preço agendado"
            title="Excluir este preço agendado?"
            description="Ele não entra em vigor e fica no histórico como cancelado."
            onClose={() => setRemove(null)}
            onConfirm={async () => {
              try {
                await sales.cancelPrice(remove.id);
                onChange(`Preço agendado de ${row.itemName} cancelado.`);
              } finally {
                state.reload();
              }
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
