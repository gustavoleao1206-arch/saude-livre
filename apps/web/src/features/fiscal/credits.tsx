"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { SupplyBadge } from "@/features/purchases/shared";
import { formatDate } from "@/lib/format";
import { ConfirmSelected, CreditDialog } from "./credit-dialog";
import { CreditLosses } from "./credit-losses";
import { creditMoney, useCreditDecision } from "./credit-shared";
import { Filter, FiscalPage, ListState, LoadState, Result, formatMoney, useCursor, useFiscal, useLoad } from "./shared";

export function FiscalCreditsPage() {
  return (
    <FiscalPage title="Créditos de CBS e IBS" credits>
      <FiscalCredits />
    </FiscalPage>
  );
}

const statusOptions = {
  pending: "Esperando decisão",
  "": "Todas",
  ...C.FISCAL_CREDIT_STATUS_LABELS,
};
/** `2026-12` → o primeiro e o último dia do mês; vazio ou incompleto → sem filtro. */
const monthRange = (month: string) => (C.FISCAL_EXPORT_MONTH_PATTERN.test(month) ? C.fiscalMonthRange(month) : {});

function FiscalCredits() {
  const { api, session } = useFiscal();
  const [tab, setTab] = useState("credits");
  const [unitId, setUnitId] = useState("");
  const [month, setMonth] = useState("");
  const [notice, setNotice] = useState({ text: "", key: 0 });
  const [revision, setRevision] = useState(0);
  const summary = useLoad(
    useCallback(() => api.creditSummary({ unitId: unitId || undefined, ...monthRange(month) }), [api, unitId, month]),
  );
  const { reload } = summary;
  const decided = useCallback(
    (text: string) => {
      setNotice((n) => ({ text, key: n.key + 1 }));
      setRevision((n) => n + 1);
      reload();
    },
    [reload],
  );
  // Só o vínculo de rede vê o CNPJ das outras unidades; os demais já recebem só o deles.
  const units = session.networkPermissions.includes("fiscal.read") ? session.units : [];
  const losses = summary.data?.losses ?? 0;
  return (
    <>
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {units.length > 1 && (
          <Filter
            label="Unidade"
            value={unitId}
            onChange={setUnitId}
            options={{ "": "Todas", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          />
        )}
        <label className="grid min-w-0 gap-2 text-sm font-medium">
          Mês da nota
          <Input className="h-11" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
        </label>
      </div>
      {summary.data ? <Totals summary={summary.data} /> : <LoadState state={summary} />}
      <Result focusKey={notice.key || undefined}>{notice.text}</Result>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Créditos" className="min-h-11 max-w-full">
          <TabsTrigger value="credits">Créditos</TabsTrigger>
          <TabsTrigger value="losses">
            <span className="whitespace-nowrap">
              Perdas ({losses}
              {losses >= C.FISCAL_CREDIT_LOSS_LIMIT ? "+" : ""})
            </span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="credits">
          <CreditList key={`${unitId}:${month}:${revision}`} unitId={unitId} month={month} onDecided={decided} />
        </TabsContent>
        <TabsContent value="losses">
          <CreditLosses unitId={unitId} onDecided={decided} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Totals({ summary }: { summary: C.FiscalCreditSummary }) {
  const { confirmed, suggested, review, cancelledToReverse } = summary;
  return (
    <div className="surface space-y-4 p-4 sm:p-6">
      <dl className="grid gap-4 sm:grid-cols-3 sm:divide-x">
        <Total label="Confirmado" amounts={confirmed} note="Já sem os estornos" />
        <Total
          label="Sugerido"
          amounts={suggested}
          note={`${suggested.count} ${suggested.count === 1 ? "espera" : "esperam"} a confirmação`}
        />
        <div className="min-w-0 space-y-1 sm:pl-6">
          <dt className="text-sm text-muted-foreground">A conferir</dt>
          <dd className="text-2xl font-semibold tabular-nums">{review}</dd>
          <dd className="text-sm text-muted-foreground">A regra não decide sozinha</dd>
        </div>
      </dl>
      {cancelledToReverse > 0 && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          {cancelledToReverse === 1
            ? "1 crédito confirmado é de nota cancelada e precisa de estorno."
            : `${cancelledToReverse} créditos confirmados são de notas canceladas e precisam de estorno.`}
        </p>
      )}
    </div>
  );
}

function Total({ label, amounts, note }: { label: string; amounts: C.FiscalCreditAmounts; note: string }) {
  return (
    <div className="min-w-0 space-y-1 sm:not-first:pl-6">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">
        {formatMoney(C.centsToMoney(C.moneyToCents(amounts.cbs) + C.moneyToCents(amounts.ibs)))}
      </dd>
      <dd className="text-sm text-muted-foreground tabular-nums">
        CBS {formatMoney(amounts.cbs)} · IBS {formatMoney(amounts.ibs)}
      </dd>
      <dd className="text-sm text-muted-foreground">{note}</dd>
    </div>
  );
}

function CreditList({
  unitId,
  month,
  onDecided,
}: {
  unitId: string;
  month: string;
  onDecided: (text: string) => void;
}) {
  const { api } = useFiscal();
  const { canDecide } = useCreditDecision();
  const [status, setStatus] = useState("pending");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [open, setOpen] = useState<C.FiscalCredit>();
  const [confirming, setConfirming] = useState(false);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        api.credits({
          unitId: unitId || undefined,
          status: status === "pending" ? "pending" : status ? C.FiscalCreditStatusSchema.parse(status) : undefined,
          ...monthRange(month),
          cursor,
          limit: 30,
        }),
      [api, unitId, status, month],
    ),
  );
  const selectable = (credit: C.FiscalCredit) =>
    credit.status === "suggested" && !credit.noteCancelled && canDecide(credit.legalEntity.id);
  const options = list.items.filter(selectable).slice(0, C.FISCAL_CREDIT_BATCH_LIMIT);
  const chosen = options.filter((credit) => selected.includes(credit.id));
  const all = options.length > 0 && chosen.length === options.length;
  return (
    <section aria-label="Lista de créditos" className="surface min-w-0 space-y-6 p-4 sm:p-6">
      <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter label="Situação" value={status} onChange={setStatus} options={statusOptions} />
      </div>
      {!!options.length && (
        <div className="flex flex-wrap items-center gap-4 rounded-lg bg-muted p-3">
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
              checked={all}
              onChange={() => setSelected(all ? [] : options.map((credit) => credit.id))}
            />
            {options.length === 1 ? "Selecionar o sugerido" : `Selecionar os ${options.length} sugeridos`}
          </label>
          <Button type="button" disabled={!chosen.length} onClick={() => setConfirming(true)}>
            {chosen.length ? `Confirmar selecionados (${chosen.length})` : "Confirmar selecionados"}
          </Button>
        </div>
      )}
      {!!list.items.length && (
        <ResponsiveFinanceTable caption="Créditos" labels={["Compra", "Nota", "Data", "CBS", "IBS", "Situação"]}>
          {list.items.map((credit) => (
            <tr key={credit.id}>
              <td>
                <div className="flex min-w-0 items-start gap-3">
                  {selectable(credit) && (
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                      aria-label={`Selecionar ${credit.description}, nota ${credit.note.number}`}
                      checked={selected.includes(credit.id)}
                      onChange={(event) =>
                        setSelected((ids) =>
                          event.target.checked ? [...ids, credit.id] : ids.filter((id) => id !== credit.id),
                        )
                      }
                    />
                  )}
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`Abrir crédito de ${credit.description}, nota ${credit.note.number}`}
                    className="min-w-0 text-left font-medium underline [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => setOpen(credit)}
                  >
                    {credit.description}
                  </button>
                </div>
              </td>
              <td>
                <span className="block">
                  {credit.note.number}
                  {credit.note.itemNumber ? `, item ${credit.note.itemNumber}` : ""}
                </span>
                <span className="block text-xs text-muted-foreground">{credit.issuer.name ?? "Não identificado"}</span>
              </td>
              <td>{formatDate(credit.referenceOn)}</td>
              <td className="tabular-nums">{creditMoney(credit.highlighted.cbs)}</td>
              <td className="tabular-nums">{creditMoney(credit.highlighted.ibs)}</td>
              <td>
                <CreditStatus credit={credit} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={
          status === "pending"
            ? {
                title: "Nada esperando decisão",
                description: "As notas novas aparecem aqui quando a regra sugere o crédito ou pede conferência.",
              }
            : { title: "Nenhum crédito encontrado", description: "Nenhum crédito com estes filtros." }
        }
      />
      {open && <CreditDialog credit={open} onClose={() => setOpen(undefined)} onDecided={onDecided} />}
      {confirming && (
        <ConfirmSelected
          credits={chosen}
          onClose={() => setConfirming(false)}
          onDecided={onDecided}
          onStale={list.reload}
        />
      )}
    </section>
  );
}

export function CreditStatus({ credit }: { credit: C.FiscalCredit }) {
  const cancelled = credit.noteCancelled && credit.status === "confirmed";
  return (
    <span className="flex flex-wrap gap-2">
      <SupplyBadge warning={credit.status === "review"}>{C.FISCAL_CREDIT_STATUS_LABELS[credit.status]}</SupplyBadge>
      {credit.noteCancelled && (
        <SupplyBadge warning>{cancelled ? "Nota cancelada: estornar" : "Nota cancelada"}</SupplyBadge>
      )}
    </span>
  );
}
