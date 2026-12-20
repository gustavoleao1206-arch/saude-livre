"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import Link from "next/link";
import { useCallback, useState, useEffect, useMemo } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Table,
  Field,
  Notice,
  Result,
  dateLabel,
  Stamp,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
  optionsFor,
  allPages,
} from "@/features/sales/shared";
import { otherExpenseCategories } from "./category-options";
import type { FinanceOptions } from "./titles";
import { groupingIssue } from "./calculations";
import { SignedMoney, unitToday } from "./shared";
import { WithheldAmount, withholdingDefaults, WithholdingFields, withholdingFieldsSchema } from "./withholdings";
/** Uma linha da baixa, como a pessoa digita. */
export const settlementLineFormSchema = z
  .object({
    titleId: z.string(),
    principal: brazilianMoneySchema(),
    interest: brazilianMoneySchema(),
    fine: brazilianMoneySchema(),
    discount: brazilianMoneySchema(),
    withholdings: withholdingFieldsSchema,
  })
  .transform((v) => ({ ...v, withheld: C.centsToMoney(C.withholdingsCents(v.withholdings)) }));
const settlementSchema = z.object({
  accountId: z.string(),
  settledOn: z.string(),
  reference: z.string(),
  lines: z.array(settlementLineFormSchema),
  deposited: z.string().optional(),
  adjustmentCategoryId: z.string().optional(),
  adjustmentNote: z.string().optional(),
});
export function SettlementForm({
  titles,
  options,
  onDone,
}: {
  titles: C.FinanceTitleListItem[];
  options: FinanceOptions;
  onDone: (b: C.SettlementBatch) => void;
}) {
  // Uma seleção nova abre outro formulário; renders do pai preservam a edição em curso.
  return (
    <SelectedSettlement key={titles.map((t) => t.id).join(",")} titles={titles} options={options} onDone={onDone} />
  );
}
function SelectedSettlement({ titles: selection, options, onDone }: Parameters<typeof SettlementForm>[0]) {
  const [titles] = useState(selection);
  const { finance, canAt } = useCommerce();
  const first = titles[0];
  const acquirer =
    first?.counterparty.kind === "acquirer" && titles.some((t) => t.direction === "receivable")
      ? first.counterparty.id
      : null;
  const extra = useLoad(
    useCallback(
      () =>
        acquirer
          ? allPages((cursor) =>
              finance.titles({ acquirerId: acquirer, origin: "acquirer_debit", openOnly: "true", cursor }),
            )
          : Promise.resolve([]),
      [finance, acquirer],
    ),
  );
  const invoices = useLoad(
    useCallback(
      async () =>
        Promise.all(titles.map((t) => (!("chargesAuthorization" in t) ? finance.title(t.id) : Promise.resolve(t)))),
      [finance, titles],
    ),
  );
  const rows = useMemo(
    () => [
      ...(invoices.data ?? []),
      ...(extra.data ?? []).filter((t) => !titles.some((v) => v.id === t.id) && canAt(t.unitId, "finance.write")),
    ],
    [invoices.data, extra.data, titles, canAt],
  );
  return (
    <>
      <LoadState state={extra} />
      <LoadState state={invoices} />
      {!extra.loading && !extra.error && !invoices.loading && !invoices.error && (
        <SettlementEditor titles={rows} options={options} onDone={onDone} />
      )}
    </>
  );
}

function SettlementEditor({
  titles,
  options,
  onDone,
}: {
  titles: C.FinanceTitleListItem[];
  options: FinanceOptions;
  onDone: (b: C.SettlementBatch) => void;
}) {
  const { finance, timezone, canAt } = useCommerce();
  const issue = groupingIssue(titles);
  const main = titles.find((t) => t.origin !== "acquirer_debit");
  if (issue || !main) return <Notice>{issue}</Notice>;
  const acquirer = main.counterparty.kind === "acquirer" && main.direction === "receivable";
  const initial = titles.reduce(
    (n, t) => n + C.moneyToCents(t.openAmount) * (t.origin === "acquirer_debit" ? -1n : 1n),
    0n,
  );
  const schema = settlementSchema
    .transform((v, ctx) => {
      let adjustment: C.SettlementAdjustmentInput | null = null;
      if (acquirer) {
        const parsed = brazilianMoneySchema().safeParse(v.deposited);
        if (!parsed.success) {
          ctx.addIssue({ code: "custom", path: ["deposited"], message: "Informe o valor depositado em reais." });
          return z.NEVER;
        }
        const lines = v.lines.reduce(
          (n, l, i) => n + C.settlementLineCents(l, titles[i]!.origin === "acquirer_debit"),
          0n,
        );
        const delta = C.moneyToCents(parsed.data) - lines;
        if (delta !== 0n)
          adjustment = {
            amount: C.centsToMoney(delta),
            categoryId: v.adjustmentCategoryId ?? "",
            note: v.adjustmentNote ?? null,
          };
      }
      return { accountId: v.accountId, settledOn: v.settledOn, reference: v.reference, lines: v.lines, adjustment };
    })
    .transform(contractInput(C.SettlementBatchCreateRequestSchema));
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        accountId: main.expectedAccount?.id ?? "",
        settledOn: unitToday(timezone),
        reference: "",
        deposited: moneyInput(C.centsToMoney(initial > 0n ? initial : 0n)),
        adjustmentCategoryId: "",
        adjustmentNote: "",
        lines: titles.map((t) => ({
          titleId: t.id,
          principal: moneyInput(t.openAmount),
          interest: "0,00",
          fine: "0,00",
          discount: "0,00",
          withholdings: withholdingDefaults(plannedOf(t)?.items),
        })),
      }}
      label="Confirmar baixa"
      onSave={async (v) => onDone(await finance.createSettlement(v))}
    >
      <p>
        {main.counterparty.name} · {C.FINANCE_TITLE_DIRECTION_LABELS[main.direction]}
      </p>
      <Notice>
        Uma baixa agrupada exige a mesma direção e empresa, fornecedor ou adquirente. Débitos do adquirente entram
        negativos, somente com principal.
      </Notice>
      <Field
        name="accountId"
        label="Conta da baixa"
        options={optionsFor(
          options.accounts.filter(
            (a) =>
              a.status === "active" &&
              canAt(a.unitId, "finance.write") &&
              ["bank", "safe"].includes(a.kind) &&
              titles.every((t) => t.legalEntityId === a.legalEntityId && (!a.unitId || a.unitId === t.unitId)),
          ),
        )}
      />
      <Field name="settledOn" label="Data da baixa" type="date" />
      <SuggestedCharges titles={titles} />
      <Field name="reference" label="Referência do extrato ou comprovante" />
      {titles.map((t, i) => (
        <fieldset className="space-y-3 rounded-lg border p-4" key={t.id}>
          <legend className="px-2 font-medium">{t.description}</legend>
          <p>
            Saldo: {formatMoney(t.openAmount)} · Vencimento: {t.dueOn ? dateLabel(t.dueOn) : "sem vencimento"}
          </p>
          {t.origin === "acquirer_debit" && (
            <p>
              Débito a compensar: <SignedMoney value={`-${t.openAmount}`} />
            </p>
          )}
          <ChargesLimit title={t} index={i} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field name={`lines.${i}.principal`} label={`Principal · linha ${i + 1}`} type="money" />
            {!["acquirer_debit", "refund", "sale_credit"].includes(t.origin) && (
              <>
                <Field
                  name={`lines.${i}.interest`}
                  label={`Juros · linha ${i + 1}`}
                  type="money"
                  help={
                    t.origin === "sale_invoice" && "lateCharges" in t && t.lateCharges
                      ? "sugerido pelo contrato"
                      : undefined
                  }
                />
                <Field
                  name={`lines.${i}.fine`}
                  label={`Multa · linha ${i + 1}`}
                  type="money"
                  help={
                    t.origin === "sale_invoice" && "lateCharges" in t && t.lateCharges
                      ? "sugerido pelo contrato"
                      : undefined
                  }
                />
                <Field name={`lines.${i}.discount`} label={`Desconto · linha ${i + 1}`} type="money" />
                <LineWithholdings title={t} index={i} />
              </>
            )}
          </div>
        </fieldset>
      ))}
      {acquirer && <Field name="deposited" label="Valor depositado pelo adquirente" type="money" />}
      <SettlementTotal titles={titles} options={options} acquirer={acquirer} />
    </CommerceForm>
  );
}
/** O que a conta prevê reter, ou o que o contrato sugere sobre o saldo. */
const plannedOf = (t: C.FinanceTitleListItem) => ("withholdings" in t ? (t as C.FinanceTitle).withholdings : null);
function LineWithholdings({ title: t, index }: { title: C.FinanceTitleListItem; index: number }) {
  const planned = plannedOf(t);
  // Do fornecedor só se retém o que a conta prevê, e que foi aprovado com ela.
  if (t.direction === "payable" && !planned) return null;
  return (
    <WithholdingFields
      name={`lines.${index}.withholdings`}
      suffix={` · linha ${index + 1}`}
      taxes={t.direction === "payable" ? planned!.items.map((w) => w.tax) : undefined}
      open={!!planned}
      help={
        t.direction === "payable"
          ? "Previsto na conta. O valor retido não sai para o fornecedor: é recolhido pela empresa. Numa baixa parcial, ajuste a parte desta baixa."
          : planned
            ? "Sugerido pelo contrato sobre o saldo. Ajuste ao que o cliente reteve de verdade."
            : "O que o cliente descontou para recolher no nome dele. Deixe zerado se ele pagou o valor cheio."
      }
    />
  );
}
function ChargesLimit({ title, index }: { title: C.FinanceTitleListItem; index: number }) {
  const { session } = useCommerce();
  const { control } = useFormContext();
  const input = useWatch({ control, name: `lines.${index}` });
  const line = settlementLineFormSchema.safeParse(input);
  if (!line.success || ["acquirer_debit", "refund", "sale_credit"].includes(title.origin)) return null;
  const detail = "settlements" in title ? (title as C.FinanceTitle) : null;
  const previous = detail?.settlements.filter((l) => !l.reversed) ?? [];
  const lines = [...previous, line.data];
  const { used, free } = C.settlementTitleChargesCents(title.direction, lines);
  const deductionFree = lines.reduce(
    (total, l) => total + C.percentOfCents(C.moneyToCents(l.principal), C.SETTLEMENT_FREE_DEDUCTION_PERCENT),
    0n,
  );
  const previousUsed = C.settlementTitleChargesCents(title.direction, previous).used;
  const auth = detail?.chargesAuthorization;
  const exceeded = used > free && (!auth || used > C.moneyToCents(auth.amount) || auth.userId === session.user.id);
  return (
    <div className="space-y-2 text-sm" aria-live="polite">
      <p>
        {title.direction === "payable"
          ? "Juros e multa precisam de autorização. Desconto livre até"
          : "Desconto e retenções livres até"}{" "}
        {formatMoney(C.centsToMoney(deductionFree))} (5% do principal das baixas não estornadas e da linha atual).
        {title.direction === "payable" && " Acima disso, o desconto inteiro soma-se aos juros e à multa no teto."}{" "}
        {auth ? `autorizado ${formatMoney(auth.amount)}` : "sem autorização"}.
      </p>
      {!!detail?.settlements.length && (
        <p>Já usado no teto nas baixas anteriores não estornadas: {formatMoney(C.centsToMoney(previousUsed))}.</p>
      )}
      {auth && (
        <p>
          Autorizado por <Stamp value={auth} /> · {auth.reason}
        </p>
      )}
      {exceeded && (
        <Notice>
          {auth?.userId === session.user.id
            ? "Quem autorizou não registra esta baixa acima do livre."
            : "Este valor passa do limite livre ou autorizado. Solicite autorização no detalhe do título antes de confirmar a baixa."}
        </Notice>
      )}
    </div>
  );
}
function SuggestedCharges({ titles }: { titles: C.FinanceTitleListItem[] }) {
  const { control, setValue } = useFormContext();
  const settledOn = useWatch({ control, name: "settledOn" });
  useEffect(() => {
    if (!C.IsoDateSchema.safeParse(settledOn).success) return;
    titles.forEach((t, i) => {
      const charges = "lateCharges" in t ? (t as C.FinanceTitle).lateCharges : null;
      const suggested =
        t.origin === "sale_invoice" && charges
          ? C.suggestLateCharges({ openAmount: t.openAmount, dueOn: t.dueOn, settledOn, charges })
          : { interest: "0.00", fine: "0.00" };
      setValue(`lines.${i}.interest`, moneyInput(suggested.interest));
      setValue(`lines.${i}.fine`, moneyInput(suggested.fine));
    });
  }, [settledOn, titles, setValue]);
  return null;
}
function SettlementTotal({
  titles,
  options,
  acquirer,
}: {
  titles: C.FinanceTitleListItem[];
  options: FinanceOptions;
  acquirer: boolean;
}) {
  const { control } = useFormContext();
  const input = useWatch({ control, name: "lines" });
  const deposited = useWatch({ control, name: "deposited" });
  const parsed = z.array(settlementLineFormSchema).safeParse(input);
  if (!parsed.success) return null;
  const sum = parsed.data.reduce((n, l, i) => n + C.settlementLineCents(l, titles[i]!.origin === "acquirer_debit"), 0n);
  const deposit = brazilianMoneySchema().safeParse(deposited);
  const adjustment = acquirer && deposit.success ? C.moneyToCents(deposit.data) - sum : 0n;
  return (
    <div className="space-y-3">
      <p className="font-semibold">
        Total das linhas: <SignedMoney value={C.centsToMoney(sum)} />
      </p>
      {acquirer && (
        <>
          <p>
            Ajuste: <SignedMoney value={C.centsToMoney(adjustment)} />
          </p>
          {adjustment !== 0n && (
            <>
              <Field
                name="adjustmentCategoryId"
                label="Categoria do ajuste"
                options={optionsFor(
                  adjustment < 0n
                    ? otherExpenseCategories(options.categories)
                    : options.categories.filter((c) => c.status === "active" && c.direction === "income"),
                )}
              />
              <Field
                name="adjustmentNote"
                label="Justificativa do ajuste"
                type="textarea"
                help="Obrigatória quando o ajuste supera R$ 1,00, em qualquer sinal."
              />
            </>
          )}
          <p className="font-semibold">Total do lote: {formatMoney(C.centsToMoney(sum + adjustment))}</p>
        </>
      )}
    </div>
  );
}
export function BatchResult({
  batch,
  onChange,
}: {
  batch: C.SettlementBatch;
  onChange: (b: C.SettlementBatch) => void;
}) {
  const { finance, network, session } = useCommerce();
  const [reverse, setReverse] = useState<C.Settlement | null>(null),
    [result, setResult] = useState("");
  return (
    <Section title="Lote de baixa">
      <Result focusKey={result}>{result}</Result>
      <p>
        {batch.account.name} · {dateLabel(batch.settledOn)} · {C.FINANCE_TITLE_DIRECTION_LABELS[batch.direction]} ·{" "}
        {formatMoney(batch.amount)}
      </p>
      <p>
        Registrado por <Stamp value={batch.recorded} />
      </p>
      <p>Referência: {batch.reference ?? "—"}</p>
      {batch.adjustment && (
        <p>
          Ajuste: <SignedMoney value={batch.adjustment.amount} /> · {batch.adjustment.category.name} ·{" "}
          {batch.adjustment.note}
        </p>
      )}
      <Table
        caption="Linhas do lote"
        labels={["Título", "Principal", "Juros / multa", "Desconto / retenção", "Efeito no lote", "Estorno"]}
      >
        {batch.lines.map((l) => (
          <tr key={l.id}>
            <td>{l.titleDescription}</td>
            <td>{formatMoney(l.principal)}</td>
            <td>
              {formatMoney(l.interest)} / {formatMoney(l.fine)}
            </td>
            <td>
              {formatMoney(l.discount)} / <WithheldAmount value={l.withheld} items={l.withholdings} />
            </td>
            <td>
              <SignedMoney value={l.amount} />
            </td>
            <td>
              {l.reversed && (
                <>
                  <Stamp value={l.reversed} />
                  <p>{l.reversed.reason}</p>
                </>
              )}
              <RecordActions
                label={l.titleDescription}
                items={[
                  {
                    key: "delete",
                    label: "Excluir",
                    tone: "danger",
                    disabledReason: l.reversed
                      ? "Baixa já estornada."
                      : !network("finance.approve")
                        ? "Sem permissão de rede para estornar baixas."
                        : batch.recorded.userId === session.user.id
                          ? "Quem registrou a baixa não estorna: peça a outra pessoa."
                          : null,
                    onSelect: () => setReverse(l),
                  },
                ]}
              />
            </td>
          </tr>
        ))}
      </Table>
      <Link href={`/financeiro/contas/${batch.account.id}`} className="inline-block underline">
        Abrir extrato da conta
      </Link>
      {reverse && (
        <DeleteDialog
          effect="reverse"
          recordName="esta baixa"
          description="Será lançado um estorno com o motivo; o título volta a ficar em aberto."
          reason={{ kind: "text" }}
          onClose={() => setReverse(null)}
          onConfirm={async (reason) => {
            onChange(await finance.reverseSettlement(reverse.id, { reason }));
            setResult("Linha estornada por um novo movimento. Título atualizado.");
          }}
        />
      )}
    </Section>
  );
}
export function BatchPage({ id }: { id: string }) {
  return (
    <CommercePage title="Lote de baixa" finance permission="finance.read">
      <BatchDetail id={id} />
    </CommercePage>
  );
}
import { CommercePage } from "@/features/sales/shared";
function BatchDetail({ id }: { id: string }) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.settlement(id), [finance, id]));
  return (
    <>
      <LoadState state={state} />
      {state.data && <BatchResult batch={state.data} onChange={state.reload} />}
    </>
  );
}

export function TitleSettlements({ title, onChange }: { title: C.FinanceTitle; onChange: () => void }) {
  const { finance, network, session } = useCommerce();
  const [reverse, setReverse] = useState<C.FinanceTitleSettlement | null>(null);
  return (
    <Section title="Histórico de baixas">
      <Table
        caption="Baixas do título"
        labels={[
          "Data",
          "Conta",
          "Principal",
          "Juros",
          "Multa",
          "Desconto",
          "Retenções",
          "Valor",
          "Registrado por",
          "Estorno",
        ]}
      >
        {title.settlements.map((line) => (
          <tr key={line.id}>
            <td>{dateLabel(line.settledOn)}</td>
            <td>{line.account.name}</td>
            <td>{formatMoney(line.principal)}</td>
            <td>{formatMoney(line.interest)}</td>
            <td>{formatMoney(line.fine)}</td>
            <td>{formatMoney(line.discount)}</td>
            <td>
              <WithheldAmount value={line.withheld} items={line.withholdings} />
            </td>
            <td>
              <SignedMoney
                value={title.direction === "payable" && !line.amount.startsWith("-") ? `-${line.amount}` : line.amount}
              />
            </td>
            <td>
              <Stamp value={line.recorded} />
            </td>
            <td>
              {line.reversed && (
                <>
                  <Stamp value={line.reversed} />
                  <p>{line.reversed.reason}</p>
                </>
              )}
              <RecordActions
                label={`${title.description}: ${dateLabel(line.settledOn)}`}
                items={[
                  {
                    key: "delete",
                    label: "Excluir",
                    tone: "danger",
                    disabledReason: line.reversed
                      ? "Baixa já estornada."
                      : title.origin === "refund"
                        ? "Devolução já paga: não se estorna."
                        : title.writtenOff
                          ? "Título com saldo abatido: não se estorna."
                          : !network("finance.approve")
                            ? "Sem permissão de rede para estornar baixas."
                            : line.recorded.userId === session.user.id
                              ? "Quem registrou a baixa não estorna: peça a outra pessoa."
                              : null,
                    onSelect: () => setReverse(line),
                  },
                ]}
              />
            </td>
          </tr>
        ))}
      </Table>
      {!title.settlements.length && <p>Nenhuma baixa registrada.</p>}
      {reverse && (
        <DeleteDialog
          effect="reverse"
          recordName="esta baixa"
          description="Será lançado um estorno com o motivo; o título volta a ficar em aberto."
          reason={{ kind: "text" }}
          onClose={() => setReverse(null)}
          onConfirm={async (reason) => {
            await finance.reverseSettlement(reverse.id, { reason });
            onChange();
          }}
        />
      )}
    </Section>
  );
}
