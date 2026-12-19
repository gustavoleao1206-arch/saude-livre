"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { SupplyBadge, useDebounced } from "@/features/purchases/shared";
import { Filter, ListState, LoadState, formatMoney, useCursor, useFiscal, useLoad } from "./shared";
import { DistributionNoteDialog } from "./distribution-note";
import {
  counterpartyDocument,
  distributionStamp,
  isSearching,
  issLabel,
  type DistributionPeriod,
} from "./distribution-shared";

const roleOptions = {
  "": "Todas",
  issued: "Emitidas",
  received: "Recebidas",
  intermediary: "Como intermediário",
  other: "Outras",
};
const statusOptions = { "": "Todas", ...C.FISCAL_DISTRIBUTION_NOTE_STATUS_LABELS };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A busca terminou, ou trouxe notas no meio do caminho: a lista e os totais da tela ficaram velhos. */
function useRefresh(sync: C.FiscalDistributionSync, refresh: () => void) {
  const { issued, received, other } = sync.counts;
  const total = issued + received + other;
  const searching = isSearching(sync);
  const seen = useRef({ total, searching, upToDateAt: sync.upToDateAt });
  useEffect(() => {
    const before = seen.current;
    seen.current = { total, searching, upToDateAt: sync.upToDateAt };
    const finished = !searching && (before.searching || before.upToDateAt !== sync.upToDateAt);
    if (finished || before.total !== total) refresh();
  }, [total, searching, sync.upToDateAt, refresh]);
}

function emptyMessage(sync: C.FiscalDistributionSync) {
  const { issued, received, other } = sync.counts;
  if (issued + received + other > 0)
    return { title: "Nenhuma nota encontrada", description: "Nenhuma nota neste período com estes filtros." };
  if (!sync.enabled) return { title: "Busca desligada", description: "Ligue a busca para trazer as notas deste CNPJ." };
  if (isSearching(sync))
    return {
      title: "Buscando as notas",
      description: "A primeira busca está em andamento. O histórico pode levar alguns minutos.",
    };
  return sync.problem
    ? { title: "Nenhuma nota ainda", description: "A busca ainda não trouxe notas. Veja a situação acima." }
    : { title: "Nenhuma nota ainda", description: "O Ambiente Nacional ainda não tem notas deste CNPJ." };
}

export function DistributionNotes({
  sync,
  period,
  onPeriod,
}: {
  sync: C.FiscalDistributionSync;
  period: DistributionPeriod;
  onPeriod: (period: DistributionPeriod) => void;
}) {
  const { api, session } = useFiscal();
  const legalEntityId = sync.legalEntity.id;
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const [typed, setTyped] = useState("");
  const [withoutPayable, setWithoutPayable] = useState(false);
  const [open, setOpen] = useState<C.FiscalDistributionNote>();
  const number = useDebounced(typed);
  const month = period.all ? null : period.month;
  const validMonth = month === null || C.FISCAL_EXPORT_MONTH_PATTERN.test(month);

  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        validMonth
          ? api.distributionNotes({
              legalEntityId,
              role: role ? C.FiscalDistributionRoleSchema.parse(role) : undefined,
              status: status ? C.FiscalDistributionNoteStatusSchema.parse(status) : undefined,
              number: number || undefined,
              withoutPayable: withoutPayable ? "true" : undefined,
              ...(month ? C.fiscalMonthRange(month) : {}),
              cursor,
              limit: 30,
            })
          : Promise.resolve({ items: [], nextCursor: null }),
      [api, legalEntityId, role, status, number, withoutPayable, month, validMonth],
    ),
  );
  const totals = useLoad(
    useCallback(
      () =>
        validMonth
          ? api.distributionSummary({ legalEntityId, ...(month ? C.fiscalMonthRange(month) : {}) })
          : Promise.resolve(null),
      [api, legalEntityId, month, validMonth],
    ),
  );
  const { reload: reloadList } = list;
  const { reload: reloadTotals } = totals;
  useRefresh(
    sync,
    useCallback(() => {
      reloadList();
      reloadTotals();
    }, [reloadList, reloadTotals]),
  );

  return (
    <section aria-label="Notas do CNPJ" className="surface min-w-0 space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-end gap-4">
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Mês da emissão
          <Input
            type="month"
            value={period.month}
            disabled={period.all}
            onChange={(event) => onPeriod({ ...period, month: event.target.value })}
          />
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={period.all}
            onChange={(event) => onPeriod({ ...period, all: event.target.checked })}
            className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
          />
          Todo o período
        </label>
      </div>
      {!validMonth && <p role="alert">Selecione um mês válido.</p>}

      {totals.data ? (
        <dl className="grid gap-4 sm:grid-cols-2 sm:divide-x">
          <Total label="Emitidas" side={totals.data.issued} />
          <Total label="Recebidas" side={totals.data.received} />
        </dl>
      ) : (
        validMonth && <LoadState state={totals} />
      )}

      <div className="grid items-end gap-4 border-t pt-5 sm:grid-cols-3">
        <Filter label="Tipo" value={role} onChange={setRole} options={roleOptions} />
        <Filter label="Situação" value={status} onChange={setStatus} options={statusOptions} />
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Número da nota
          <Input
            className="h-11"
            inputMode="numeric"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value.replace(/\D/g, "").slice(0, 13))}
          />
        </label>
        {session.networkPermissions.includes("finance.read") && (
          <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-3">
            <input
              type="checkbox"
              checked={withoutPayable}
              onChange={(event) => setWithoutPayable(event.target.checked)}
              className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
            />
            Só as recebidas sem conta a pagar
          </label>
        )}
      </div>

      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Notas emitidas e recebidas"
          labels={["Número", "Tipo", "Emissão", "Cliente ou fornecedor", "Valor", "ISS", "Situação"]}
        >
          {list.items.map((note) => {
            const amount = formatMoney(note.amount);
            const document = counterpartyDocument(note.counterparty);
            return (
              <tr key={note.id}>
                <td>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`Abrir nota ${note.number}, ${C.FISCAL_DISTRIBUTION_ROLE_LABELS[note.role]}`}
                    className="text-left font-medium underline focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => setOpen(note)}
                  >
                    {note.number}
                  </button>
                </td>
                <td>{C.FISCAL_DISTRIBUTION_ROLE_LABELS[note.role]}</td>
                <td>{distributionStamp(note.issuedAt)}</td>
                <td>
                  <span className="block">{note.counterparty.name ?? "Não identificado"}</span>
                  {document && <span className="block text-xs text-muted-foreground">{document}</span>}
                </td>
                <td>{note.status === "active" ? amount : <s>{amount}</s>}</td>
                <td>{issLabel(note)}</td>
                <td>
                  <SupplyBadge warning={note.status !== "active"}>
                    {C.FISCAL_DISTRIBUTION_NOTE_STATUS_LABELS[note.status]}
                  </SupplyBadge>
                </td>
              </tr>
            );
          })}
        </ResponsiveFinanceTable>
      )}
      <ListState list={list} empty={emptyMessage(sync)} />
      {open && <DistributionNoteDialog note={open} onClose={() => setOpen(undefined)} onChange={reloadList} />}
    </section>
  );
}

function Total({ label, side }: { label: string; side: C.FiscalDistributionSummary["issued"] }) {
  return (
    <div className="min-w-0 space-y-1 sm:not-first:pl-6">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{formatMoney(side.amount)}</dd>
      <dd className="text-sm text-muted-foreground">
        {plural(side.count, "nota", "notas")} · ISS {formatMoney(side.issAmount)}
      </dd>
      {side.cancelled > 0 && (
        <dd className="text-sm text-muted-foreground">
          {plural(side.cancelled, "cancelada, fora da soma", "canceladas, fora da soma")}
        </dd>
      )}
    </div>
  );
}
