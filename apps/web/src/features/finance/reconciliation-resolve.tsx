"use client";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useFormContext, useWatch, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  Field,
  formatMoney,
  LoadState,
  Modal,
  moneyInput,
  Notice,
  optionsFor,
  useCommerce,
  useLoad,
} from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { incomeCategoriesWithoutSales, otherExpenseCategories } from "./category-options";
import { BankAmount, BankLineText, Choices, Disclosure, plural, sumMoney } from "./reconciliation-shared";
import { settlementLineFormSchema } from "./settlements";
import { Filter } from "./shared";
import { CompetenceField } from "./title-competence";
import { CounterpartyFields, useFinanceOptions, type FinanceOptions } from "./titles";
import { withholdingDefaults, WithholdingFields } from "./withholdings";

/*
 * O destino de um lançamento do banco (ADR-0059 §5). A baixa, o depósito, a transferência e o lançamento novo nascem com a data e o
 * valor do banco; a API confere a soma dos dois lados.
 */
type Line = Pick<C.BankStatementLine, "id" | "postedOn" | "amount" | "memo" | "reference">;
type Destination = "match" | "title" | "card" | "deposit" | "transfer" | "entry" | "offset" | "ignored";
type Options = Pick<
  C.BankLineOptions,
  "movements" | "titles" | "cards" | "deposits" | "opposites" | "accounts" | "truncated"
>;
interface Target {
  readonly account: C.BankReconciliationAccount;
  readonly lines: readonly Line[];
  readonly send: (resolution: C.BankResolution, message: string, lineIds?: string[]) => Promise<void>;
}

const cents = C.moneyToCents;
const abs = (value: bigint) => (value < 0n ? -value : value);
const shift = (on: string, days: number) =>
  new Date(Date.parse(`${on}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** `items.0.resolution.titles.1.principal` → `titles.1.principal`: o caminho do campo neste formulário. */
export function withoutItemPath(error: unknown): unknown {
  if (!(error instanceof ProblemError) || !error.problem.errors) return error;
  return new ProblemError({
    ...error.problem,
    errors: error.problem.errors.map((e) => ({
      ...e,
      path: e.path.replace(/^items\.\d+(?:\.(?:resolution(?:\.|$))?|$)/, ""),
    })),
  });
}

export function ResolveDialog({
  account,
  lines,
  onClose,
  onDone,
}: {
  account: C.BankReconciliationAccount;
  lines: readonly Line[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { finance } = useCommerce();
  const [single] = lines;
  const state = useLoad(
    useCallback(async (): Promise<Options> => {
      if (lines.length === 1) return finance.bankLineOptions(lines[0]!.id);
      const days = lines.map((l) => l.postedOn).sort();
      const { items, nextCursor } = await finance.bankMovements({
        accountId: account.id,
        from: shift(days[0]!, -10),
        to: shift(days.at(-1)!, 10),
        limit: 100,
      });
      return {
        movements: items,
        titles: [],
        cards: [],
        deposits: [],
        opposites: [],
        accounts: [],
        truncated: nextCursor !== null,
      };
    }, [finance, account.id, lines]),
  );
  const send: Target["send"] = async (resolution, message, lineIds = lines.map((l) => l.id)) => {
    try {
      await finance.reconcileBank({ accountId: account.id, items: [{ lineIds, resolution }] });
    } catch (error) {
      throw withoutItemPath(error);
    }
    onDone(message);
  };
  return (
    <Modal
      title={lines.length === 1 ? "Resolver lançamento" : `Resolver ${lines.length} lançamentos juntos`}
      description={`${account.name} · ${account.legalEntity.name}`}
      onClose={onClose}
    >
      {lines.length === 1 && single ? (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-lg bg-muted/40 p-4 text-sm">
          <BankLineText line={single} />
          <BankAmount value={single.amount} />
        </div>
      ) : (
        <div className="space-y-2 rounded-lg bg-muted/40 p-4 text-sm">
          <ul className="max-h-40 space-y-2 overflow-y-auto">
            {lines.map((line) => (
              <li key={line.id} className="flex flex-wrap justify-between gap-x-4">
                <BankLineText line={line} />
                <BankAmount value={line.amount} />
              </li>
            ))}
          </ul>
          <p className="flex justify-between gap-4 border-t pt-2 font-semibold">
            <span>Soma</span>
            <BankAmount value={sumMoney(lines.map((l) => l.amount))} />
          </p>
        </div>
      )}
      <LoadState state={state} />
      {state.data && <Resolution target={{ account, lines, send }} options={state.data} />}
    </Modal>
  );
}

function Resolution({ target, options }: { target: Target; options: Options }) {
  const { lines, account } = target;
  const total = cents(sumMoney(lines.map((l) => l.amount)));
  const incoming = total > 0n;
  const one = lines.length === 1;
  const counted = (label: string, list: readonly unknown[]) =>
    list.length ? { label: `${label} (${list.length})` } : {};
  const labels: Partial<Record<Destination, string>> = {
    match: counted("Já está no CRM", options.movements).label,
    deposit: counted("Depósito do cofre", options.deposits).label,
    card: counted("Repasse de cartão", options.cards).label,
    title: counted(incoming ? "Baixa de conta a receber" : "Baixa de conta a pagar", options.titles).label,
    transfer: options.accounts.length
      ? incoming
        ? "Transferência de outra conta"
        : "Transferência para outra conta"
      : undefined,
    entry: one && account.status === "active" ? (incoming ? "Receita nova" : "Despesa nova") : undefined,
    offset: options.opposites.length || (!one && total === 0n) ? "Crédito e débito que se anulam" : undefined,
    ignored: "Ignorar",
  };
  const exact = (value: string | undefined) => value !== undefined && cents(value) === total;
  const likely = (
    [
      ["match", options.movements[0]?.amount],
      ["deposit", options.deposits[0]?.amount],
      ["card", options.cards[0]?.open],
      ["title", options.titles[0] && C.centsToMoney(netOpen(options.titles[0]))],
    ] as const
  ).find(([, value]) => exact(value))?.[0];
  const [destination, setDestination] = useState<Destination | "">(likely ?? (one || total !== 0n ? "" : "offset"));
  const available = Object.fromEntries(Object.entries(labels).filter(([, label]) => label)) as Record<string, string>;
  return (
    <div className="space-y-5">
      <Filter
        label="O que é este dinheiro?"
        emptyLabel="Selecione"
        value={destination}
        onChange={(value) => setDestination(value as Destination | "")}
        options={available}
      />
      {options.truncated && destination && !["transfer", "entry", "ignored"].includes(destination) && (
        <p className="text-sm text-muted-foreground">
          Só os mais parecidos aparecem aqui. Se não achar, registre no Financeiro e volte em “Já está no CRM”.
        </p>
      )}
      {destination === "match" && <Match target={target} movements={options.movements} total={total} />}
      {destination === "title" && <Titles target={target} titles={options.titles} total={total} />}
      {destination === "card" && <Cards target={target} cards={options.cards} total={total} />}
      {destination === "deposit" && <Deposit target={target} deposits={options.deposits} total={total} />}
      {destination === "transfer" && <Transfer target={target} accounts={options.accounts} incoming={incoming} />}
      {destination === "entry" && <Entry target={target} incoming={incoming} />}
      {destination === "offset" && <Offset target={target} opposites={options.opposites} />}
      {destination === "ignored" && <Ignore target={target} />}
    </div>
  );
}

/** Quanto foi escolhido e quanto falta para chegar ao valor do banco. */
function Balance({ chosen, total }: { chosen: bigint; total: bigint }) {
  const missing = total - chosen;
  return (
    <p role="status" className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-lg bg-muted/40 p-3 text-sm">
      <span>Escolhido: {formatMoney(C.centsToMoney(abs(chosen)))}</span>
      <span className={missing === 0n ? "font-medium text-success" : "font-medium text-warning"}>
        {missing === 0n
          ? "Igual ao valor do banco"
          : `Diferença de ${formatMoney(C.centsToMoney(abs(missing)))} para o valor do banco`}
      </span>
    </p>
  );
}
const mismatch = "A soma precisa ser igual ao valor do lançamento do banco.";

/** Formulário cujo valor já está na seleção da tela: só confere e envia. */
function Selection({
  resolution,
  problem,
  label,
  onSave,
  children,
}: {
  resolution: C.BankResolution;
  problem: string | null;
  label: string;
  onSave: (resolution: C.BankResolution) => Promise<void>;
  children: ReactNode;
}) {
  const schema = z.unknown().transform((_, ctx): C.BankResolution => {
    if (problem === null) return resolution;
    ctx.addIssue({ code: "custom", message: problem });
    return z.NEVER;
  });
  return (
    <SupplyForm schema={schema} defaults={{}} label={label} onSave={onSave} savedMessage="">
      {children}
    </SupplyForm>
  );
}

function Match({
  target,
  movements,
  total,
}: {
  target: Target;
  movements: readonly C.BankReconciliationMovement[];
  total: bigint;
}) {
  const exact = movements[0] && cents(movements[0].amount) === total ? [movements[0].id] : [];
  const [chosen, setChosen] = useState<string[]>(exact);
  const sum = cents(sumMoney(movements.filter((m) => chosen.includes(m.id)).map((m) => m.amount)));
  return (
    <Selection
      resolution={{ kind: "match", movementIds: chosen }}
      problem={!chosen.length ? "Escolha o lançamento do CRM." : sum === total ? null : mismatch}
      label="Conciliar"
      onSave={(value) => target.send(value, "Lançamento conciliado.")}
    >
      <Choices
        legend="Lançamentos do CRM nesta conta"
        many
        items={movements.map((m) => ({
          id: m.id,
          title: m.description,
          detail: formatDate(m.businessDate),
          amount: m.amount,
        }))}
        chosen={chosen}
        onChange={setChosen}
      />
      <Balance chosen={sum} total={total} />
    </Selection>
  );
}

function Offset({ target, opposites }: { target: Target; opposites: C.BankLineOptions["opposites"] }) {
  const [chosen, setChosen] = useState<string[]>(opposites[0] ? [opposites[0].id] : []);
  const many = target.lines.length > 1;
  return (
    <Selection
      resolution={{ kind: "offset" }}
      problem={many || chosen.length ? null : "Escolha o outro lançamento."}
      label="Anular os dois"
      onSave={(value) =>
        target.send(value, "Lançamentos anulados entre si.", [...target.lines.map((l) => l.id), ...chosen])
      }
    >
      {!many && (
        <Choices
          legend="Lançamento contrário no extrato"
          items={opposites.map((l) => ({
            id: l.id,
            title: l.memo || "Sem histórico",
            detail: formatDate(l.postedOn),
            amount: l.amount,
          }))}
          chosen={chosen}
          onChange={setChosen}
        />
      )}
      <p className="text-sm text-muted-foreground">
        Use quando o banco estornou o próprio lançamento. Nada é registrado no Financeiro.
      </p>
    </Selection>
  );
}

const resolutionOf = contractInput(C.BankResolutionSchema);

function Ignore({ target }: { target: Target }) {
  // "Anterior ao saldo inicial" é automático.
  const reasons = Object.fromEntries(
    Object.entries(C.BANK_IGNORE_REASON_LABELS).filter(([reason]) => reason !== "before_opening"),
  );
  const schema = z
    .object({ reason: z.string(), note: z.string() })
    .superRefine((v, ctx) => {
      if (v.reason === "other" && v.note.trim().length < 3)
        ctx.addIssue({ code: "custom", path: ["note"], message: "Explique por que o lançamento fica de fora" });
    })
    .transform((v) => ({ kind: "ignored", ...v }))
    .transform(resolutionOf);
  return (
    <SupplyForm
      schema={schema}
      defaults={{ reason: "", note: "" }}
      label="Ignorar"
      savedMessage=""
      onSave={(value) =>
        target.send(value, target.lines.length === 1 ? "Lançamento ignorado." : "Lançamentos ignorados.")
      }
    >
      <p className="text-sm text-muted-foreground">
        Nada é registrado no Financeiro, e o valor continua na diferença entre os saldos. Dá para desfazer depois.
      </p>
      <Field name="reason" label="Motivo" options={reasons} />
      <Field name="note" label="Explicação" type="textarea" help="Obrigatória em “Outro motivo”." />
    </SupplyForm>
  );
}

function Deposit({
  target,
  deposits,
  total,
}: {
  target: Target;
  deposits: readonly C.BankDepositOption[];
  total: bigint;
}) {
  const first = deposits[0];
  const [chosen, setChosen] = useState<string[]>(first && cents(first.amount) === total ? [first.id] : []);
  const deposit = deposits.find((d) => d.id === chosen[0]);
  const difference = deposit ? total - cents(deposit.amount) : 0n;
  const schema = z
    .object({ note: z.string() })
    .superRefine((v, ctx) => {
      if (!deposit) ctx.addIssue({ code: "custom", message: "Escolha o depósito." });
      else if (difference !== 0n && v.note.trim().length < 3)
        ctx.addIssue({ code: "custom", path: ["note"], message: "Explique a diferença de valor" });
    })
    .transform((v) => ({ kind: "deposit", transferId: chosen[0] ?? "", note: v.note }))
    .transform(resolutionOf);
  return (
    <SupplyForm
      schema={schema}
      defaults={{ note: "" }}
      label="Confirmar depósito e conciliar"
      savedMessage=""
      onSave={(value) => target.send(value, "Depósito confirmado e conciliado.")}
    >
      <Choices
        legend="Depósitos a caminho desta conta"
        items={deposits.map((d) => ({
          id: d.id,
          title: d.from,
          detail: `Enviado em ${formatDate(d.sentOn)}`,
          amount: d.amount,
        }))}
        chosen={chosen}
        onChange={setChosen}
      />
      {deposit && difference !== 0n && (
        <Notice>
          O banco recebeu {formatMoney(C.centsToMoney(abs(difference)))} a {difference > 0n ? "mais" : "menos"} do que
          saiu do cofre. Explique na nota. Quem enviou o depósito não confirma com diferença.
        </Notice>
      )}
      <Field name="note" label="Nota" type="textarea" />
    </SupplyForm>
  );
}

function Transfer({
  target,
  accounts,
  incoming,
}: {
  target: Target;
  accounts: C.BankLineOptions["accounts"];
  incoming: boolean;
}) {
  const schema = z
    .object({ accountId: z.string(), note: z.string() })
    .transform((v) => ({ kind: "transfer", ...v }))
    .transform(resolutionOf);
  return (
    <SupplyForm
      schema={schema}
      defaults={{ accountId: "", note: "" }}
      label="Registrar transferência e conciliar"
      savedMessage=""
      onSave={(value) => target.send(value, "Transferência registrada e conciliada.")}
    >
      <p className="text-sm text-muted-foreground">
        O outro lado entra no CRM com a mesma data. Se os dois bancos já têm extrato, concilie a outra conta em “Já está
        no CRM”.
      </p>
      <Field
        name="accountId"
        label={incoming ? "Conta de onde veio" : "Conta para onde foi"}
        options={optionsFor([...accounts])}
      />
      <Field name="note" label="Nota" type="textarea" />
    </SupplyForm>
  );
}

// ---------------------------------------------------------------- baixa de contas

/** O que o banco mostra de uma conta: o saldo menos as retenções previstas, com o sinal do banco. */
const netOpen = (t: C.BankTitleOption) => {
  const value = cents(t.open);
  const net = abs(value) - C.withholdingsCents(t.withholdings);
  return value < 0n ? -net : net;
};
const titleText = (t: C.BankTitleOption) => `${t.description} · ${t.counterparty}`;
const titleDetail = (t: C.BankTitleOption) =>
  `${t.dueOn ? `Vence em ${formatDate(t.dueOn)}` : "Sem vencimento"} · ${t.unitName}`;

function Titles({ target, titles, total }: { target: Target; titles: readonly C.BankTitleOption[]; total: bigint }) {
  const exact = titles[0] && netOpen(titles[0]) === total ? [titles[0].id] : [];
  const [chosen, setChosen] = useState<string[]>(exact);
  const rows = chosen.map((id) => titles.find((t) => t.id === id)!);
  return (
    <div className="space-y-5">
      <Choices
        legend="Contas em aberto"
        many
        items={titles.map((t) => ({ id: t.id, title: titleText(t), detail: titleDetail(t), amount: t.open }))}
        chosen={chosen}
        onChange={setChosen}
      />
      {rows.length ? (
        <TitleLines key={chosen.join()} target={target} titles={rows} total={total} />
      ) : (
        <p className="text-sm text-muted-foreground">Escolha a conta que este dinheiro quitou.</p>
      )}
    </div>
  );
}

const settlementSchema = z.object({ titles: z.array(settlementLineFormSchema) });
const sumLines = (lines: readonly z.output<typeof settlementLineFormSchema>[]) =>
  lines.reduce((sum, line) => sum + C.settlementLineCents(line), 0n);

function TitleLines({ target, titles, total }: { target: Target; titles: C.BankTitleOption[]; total: bigint }) {
  const value = abs(total);
  const same = titles.reduce((sum, t) => sum + abs(netOpen(t)), 0n) === value;
  const schema = settlementSchema
    .superRefine((v, ctx) => {
      if (sumLines(v.titles) !== value) ctx.addIssue({ code: "custom", message: mismatch });
    })
    .transform((v) => ({ kind: "settlement", titles: v.titles, adjustment: null }))
    .transform(resolutionOf);
  /** Uma conta só e o banco com menos: é uma baixa parcial. */
  const partial = titles.length === 1 && !titles[0]!.withholdings.length && value < abs(cents(titles[0]!.open));
  return (
    <SupplyForm
      schema={schema}
      defaults={{
        titles: titles.map((t) => ({
          titleId: t.id,
          principal: moneyInput(C.centsToMoney(partial ? value : abs(cents(t.open)))),
          interest: "0,00",
          fine: "0,00",
          discount: "0,00",
          withholdings: withholdingDefaults(t.withholdings),
        })),
      }}
      label="Dar baixa e conciliar"
      savedMessage=""
      onSave={(v) => target.send(v, `Baixa de ${plural(titles.length, "conta", "contas")} registrada e conciliada.`)}
    >
      {titles.map((t, i) => {
        const suffix = titles.length > 1 ? ` · conta ${i + 1}` : "";
        const payable = t.open.startsWith("-");
        return (
          <fieldset key={t.id} className="min-w-0 space-y-3 rounded-lg border p-4">
            <legend className="max-w-full px-2 text-sm font-medium [overflow-wrap:anywhere]">{titleText(t)}</legend>
            <Field
              name={`titles.${i}.principal`}
              label={`Valor da baixa${suffix}`}
              type="money"
              help={`Em aberto: ${formatMoney(C.centsToMoney(abs(cents(t.open))))}.`}
            />
            {!["refund", "sale_credit"].includes(t.origin) && (
              <>
                <Disclosure title={`Juros, multa ou desconto${suffix}`} open={!same && !partial}>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field name={`titles.${i}.interest`} label={`Juros${suffix}`} type="money" />
                    <Field name={`titles.${i}.fine`} label={`Multa${suffix}`} type="money" />
                    <Field name={`titles.${i}.discount`} label={`Desconto${suffix}`} type="money" />
                  </div>
                </Disclosure>
                {(!payable || t.withholdings.length > 0) && (
                  <WithholdingFields
                    name={`titles.${i}.withholdings`}
                    suffix={suffix}
                    taxes={payable ? t.withholdings.map((w) => w.tax) : undefined}
                    open={t.withholdings.length > 0}
                    help={
                      payable
                        ? "Previsto na conta. O valor retido não sai para o fornecedor."
                        : "O que o cliente descontou para recolher no nome dele."
                    }
                  />
                )}
              </>
            )}
          </fieldset>
        );
      })}
      <LinesBalance total={value} />
    </SupplyForm>
  );
}
function LinesBalance({ total }: { total: bigint }) {
  const { control } = useFormContext();
  const parsed = settlementSchema.shape.titles.safeParse(useWatch({ control, name: "titles" }));
  return parsed.success ? <Balance chosen={sumLines(parsed.data)} total={total} /> : null;
}

/** O repasse: as parcelas do dia e, se o valor não fechar, o ajuste com categoria. */
function Cards({ target, cards, total }: { target: Target; cards: readonly C.BankCardOption[]; total: bigint }) {
  const [chosen, setChosen] = useState<string[]>(
    cards[0] && cents(cards[0].open) === total ? cards[0].titles.map((t) => t.id) : [],
  );
  const titles = cards.flatMap((c) => c.titles).filter((t) => chosen.includes(t.id));
  const sum = cents(sumMoney(titles.map((t) => t.open)));
  const difference = total - sum;
  const schema = z
    .object({ categoryId: z.string(), note: z.string() })
    .superRefine((_, ctx) => {
      if (!titles.length) ctx.addIssue({ code: "custom", message: "Escolha as parcelas do repasse." });
    })
    .transform((v) => ({
      kind: "settlement",
      titles: titles.map((t) => ({ titleId: t.id, principal: C.centsToMoney(abs(cents(t.open))) })),
      adjustment: difference === 0n ? null : { amount: C.centsToMoney(difference), ...v },
    }))
    .transform((v, ctx) => {
      const parsed = C.BankResolutionSchema.safeParse(v);
      if (parsed.success) return parsed.data;
      for (const issue of parsed.error.issues)
        ctx.addIssue({
          code: "custom",
          path: issue.path[0] === "adjustment" ? issue.path.slice(1) : issue.path,
          message: issue.message,
        });
      return z.NEVER;
    });
  const whole = (card: C.BankCardOption) => card.titles.every((t) => chosen.includes(t.id));
  return (
    <SupplyForm
      schema={schema}
      defaults={{ categoryId: "", note: "" }}
      label="Dar baixa no repasse e conciliar"
      savedMessage=""
      onSave={(value) => target.send(value, "Repasse baixado e conciliado.")}
    >
      <fieldset className="min-w-0 space-y-2">
        <legend className="text-sm font-medium">Parcelas que vieram neste repasse</legend>
        <div className="max-h-80 divide-y overflow-y-auto rounded-lg border">
          {cards.map((card) => {
            const ids = card.titles.map((t) => t.id);
            const label = `${card.acquirer.name} · vence em ${formatDate(card.dueOn)}`;
            return (
              <div key={`${card.acquirer.id}:${card.dueOn}`} className="space-y-2 p-3 text-sm">
                <label className="flex min-h-11 cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-primary"
                    checked={whole(card)}
                    onChange={() =>
                      setChosen(
                        whole(card) ? chosen.filter((id) => !ids.includes(id)) : [...new Set([...chosen, ...ids])],
                      )
                    }
                  />
                  <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-4">
                    <span className="min-w-0">
                      {label}
                      <span className="block text-xs text-muted-foreground">
                        {plural(ids.length, "parcela", "parcelas")}
                      </span>
                    </span>
                    <BankAmount value={card.open} />
                  </span>
                </label>
                <div className="pl-7">
                  <Disclosure title={`Escolher parcelas de ${label}`}>
                    <Choices
                      legend={`Parcelas de ${label}`}
                      many
                      items={card.titles.map((t) => ({
                        id: t.id,
                        title: t.description,
                        detail: t.unitName,
                        amount: t.open,
                      }))}
                      chosen={chosen.filter((id) => ids.includes(id))}
                      onChange={(next) => setChosen([...chosen.filter((id) => !ids.includes(id)), ...next])}
                    />
                  </Disclosure>
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
      <Balance chosen={sum} total={total} />
      {titles.length > 0 && difference !== 0n && <CardDifference discounted={difference < 0n} />}
    </SupplyForm>
  );
}
function CardDifference({ discounted }: { discounted: boolean }) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.categories({}), [finance]));
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {discounted
          ? "A adquirente descontou a diferença. Diga em qual despesa ela entra."
          : "A adquirente pagou a mais. Diga em qual receita a diferença entra."}
      </p>
      <LoadState state={state} />
      {state.data && (
        <Field
          name="categoryId"
          label="Categoria da diferença"
          options={optionsFor(
            discounted
              ? otherExpenseCategories(state.data.items)
              : state.data.items.filter((c) => c.status === "active" && c.direction === "income"),
          )}
        />
      )}
      <Field
        name="note"
        label="Justificativa"
        type="textarea"
        help="Obrigatória quando a diferença passa de R$ 1,00."
      />
    </>
  );
}

// ---------------------------------------------------------------- lançamento novo

function Entry({ target, incoming }: { target: Target; incoming: boolean }) {
  const state = useFinanceOptions();
  return (
    <>
      <LoadState state={state} />
      {state.data && <EntryForm target={target} incoming={incoming} options={state.data} />}
    </>
  );
}
const entrySchema = z
  .object({
    unitId: z.string(),
    categoryId: z.string(),
    counterparty: z.object({
      kind: z.string(),
      companyId: z.string(),
      supplierId: z.string(),
      name: z.string(),
    }),
    description: z.string(),
    documentNumber: z.string(),
    competence: z.string(),
  })
  .transform((v) => ({ kind: "entry", ...v, competence: v.competence || null }))
  .transform(resolutionOf);
function EntryForm({ target, incoming, options }: { target: Target; incoming: boolean; options: FinanceOptions }) {
  const { session, canAt } = useCommerce();
  const { account, lines } = target;
  const units = session.units.filter(
    (u) =>
      u.legalEntityId === account.legalEntity.id &&
      (!account.unit || u.id === account.unit.id) &&
      canAt(u.id, "finance.write"),
  );
  const defaults = useMemo<FieldValues>(
    () => ({
      unitId: (units.find((u) => u.id === session.activeUnitId) ?? units[0])?.id ?? "",
      categoryId: "",
      // O caso mais comum é a tarifa ou o rendimento do próprio banco; a pessoa troca quando for outro.
      counterparty: { kind: "other", companyId: "", supplierId: "", name: account.name },
      description: lines[0]!.memo,
      documentNumber: "",
      competence: lines[0]!.postedOn.slice(0, 7),
    }),
    // Só o ponto de partida do formulário: as edições da pessoa ficam nele.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return (
    <SupplyForm
      schema={entrySchema}
      defaults={defaults}
      label={incoming ? "Registrar receita e conciliar" : "Registrar despesa e conciliar"}
      savedMessage=""
      onSave={(value) =>
        target.send(value, incoming ? "Receita registrada e conciliada." : "Despesa registrada e conciliada.")
      }
    >
      <p className="text-sm text-muted-foreground">
        {incoming
          ? "Para rendimento, reembolso e outras entradas que não são venda. Entra já recebida, na data do banco."
          : "Para tarifa, juros e outras saídas sem conta a pagar. Entra já paga, na data do banco, e outra pessoa confere depois."}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="unitId" label="Unidade" options={optionsFor(units)} />
        <Field
          name="categoryId"
          label="Categoria"
          options={optionsFor(
            incoming ? incomeCategoriesWithoutSales(options.categories) : otherExpenseCategories(options.categories),
          )}
        />
        <CounterpartyFields options={options} />
      </div>
      <Field name="description" label="Descrição" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="documentNumber"
          label="Número do documento"
          help={incoming ? undefined : "Sem documento, a despesa aparece na aba Documentos até o fechamento do mês."}
        />
        <CompetenceField help="O mês em que entra no resultado." />
      </div>
    </SupplyForm>
  );
}
