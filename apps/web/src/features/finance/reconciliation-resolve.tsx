"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useFormContext, useWatch, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  brazilianMoneySchema,
  Field,
  formatMoney,
  LoadState,
  Modal,
  moneyInput,
  Notice,
  optionsFor,
  useCommerce,
  useDebounced,
  useLoad,
} from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { incomeCategoriesWithoutSales, otherExpenseCategories } from "./category-options";
import {
  BankAmount,
  BankLineText,
  bankMoney,
  Choices,
  Disclosure,
  linkClass,
  plural,
  sumMoney,
} from "./reconciliation-shared";
import { settlementLineFormSchema } from "./settlements";
import { useSystemName } from "./workspace/rollout";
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
type Options = Omit<C.BankLineOptions, "line">;
interface Target {
  readonly account: C.BankReconciliationAccount;
  readonly lines: readonly Line[];
  readonly send: (resolution: C.BankResolution, message: string, lineIds?: string[]) => Promise<void>;
}

const cents = C.moneyToCents;
const abs = (value: bigint) => (value < 0n ? -value : value);
const shift = (on: string, days: number) =>
  new Date(Date.parse(`${on}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const renamePaths = (error: unknown, rename: (path: string) => string): unknown =>
  error instanceof ProblemError && error.problem.errors
    ? new ProblemError({
        ...error.problem,
        errors: error.problem.errors.map((e) => ({ ...e, path: rename(e.path) })),
      })
    : error;
/** `items.0.resolution.titles.1.principal` → `titles.1.principal`: o caminho do campo neste formulário. */
export const withoutItemPath = (error: unknown): unknown =>
  renamePaths(error, (path) =>
    path.replace(/^items\.\d+(?:\.(?:resolution(?:\.|$))?|$)/, "").replace(/^adjustment\./, ""),
  );

export function ResolveDialog({
  account,
  lines,
  onClose,
  onDone,
}: {
  account: C.BankReconciliationAccount;
  lines: readonly Line[];
  /** `stale`: um envio foi recusado, e a lista de trás pode ter mudado. */
  onClose: (stale: boolean) => void;
  onDone: (message: string) => void;
}) {
  const { finance } = useCommerce();
  const [refused, setRefused] = useState(false);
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
        cardDebits: [],
        deposits: [],
        opposites: [],
        accounts: [],
        truncated: nextCursor === null ? [] : ["movements"],
      };
    }, [finance, account.id, lines]),
  );
  const send: Target["send"] = async (resolution, message, lineIds = lines.map((l) => l.id)) => {
    try {
      await finance.reconcileBank({ accountId: account.id, items: [{ lineIds, resolution }] });
    } catch (error) {
      setRefused(true);
      throw withoutItemPath(error);
    }
    onDone(message);
  };
  return (
    <Modal
      title={lines.length === 1 ? "Resolver lançamento" : `Resolver ${lines.length} lançamentos juntos`}
      description={`${account.name} · ${account.legalEntity.name}`}
      onClose={() => onClose(refused)}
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

/** Uma opção com o valor do banco, dentro da janela de datas da origem dela. */
interface Exact {
  readonly destination: "match" | "deposit" | "card" | "title";
  readonly id: string;
}
const cardKey = (card: C.BankCardOption) => `${card.acquirer.id}:${card.dueOn}`;
function exactOptions(options: Options, lines: readonly Line[], total: bigint): Exact[] {
  const { movement, deposit, card } = C.BANK_MATCH_WINDOWS;
  const all = [
    ...options.movements.map((m) => ({
      ...movement,
      destination: "match" as const,
      id: m.id,
      on: m.businessDate,
      cents: cents(m.amount),
    })),
    ...options.deposits.map((d) => ({
      ...deposit,
      destination: "deposit" as const,
      id: d.id,
      on: d.sentOn,
      cents: cents(d.amount),
    })),
    ...options.cards
      .filter((c) => c.titles.length > 0)
      .map((c) => ({ ...card, destination: "card" as const, id: cardKey(c), on: c.dueOn, cents: cents(c.open) })),
    ...options.titles.map((t) => ({
      ...C.bankTitleMatch(t),
      destination: "title" as const,
      id: t.id,
      cents: netOpen(t),
    })),
  ];
  return all.filter((c) => c.cents === total && lines.every((l) => C.withinBankWindow(c, l.postedOn)));
}
/** A conta desativada e o dinheiro de antes do saldo inicial não recebem lançamento novo: só se ligam, se anulam ou ficam de fora. */
const withoutNew = (options: Options): Options => ({
  ...options,
  titles: [],
  cards: [],
  cardDebits: [],
  deposits: [],
  accounts: [],
});

function Resolution({ target, options: loaded }: { target: Target; options: Options }) {
  const system = useSystemName();
  const { lines, account } = target;
  const total = cents(sumMoney(lines.map((l) => l.amount)));
  const incoming = total > 0n;
  const one = lines.length === 1;
  const opened = account.openedOn;
  const early = opened !== null && lines.some((l) => l.postedOn < opened);
  const closed = account.status !== "active";
  const options = useMemo(() => (early || closed ? withoutNew(loaded) : loaded), [loaded, early, closed]);
  const exact = useMemo(() => exactOptions(options, lines, total), [options, lines, total]);
  const cutList = (list: C.BankLineOptions["truncated"][number]) => options.truncated.includes(list);
  const counted = (label: string, list: Exclude<keyof Options, "truncated" | "accounts">) =>
    options[list].length ? `${label} (${options[list].length}${cutList(list) ? "+" : ""})` : undefined;
  const labels: Partial<Record<Destination, string>> = {
    match: counted(`Já está no ${system}`, "movements") ?? (one ? undefined : `Já está no ${system}`),
    deposit: counted("Depósito do cofre", "deposits"),
    card: counted("Repasse de cartão", "cards"),
    title: counted(incoming ? "Baixa de conta a receber" : "Baixa de conta a pagar", "titles"),
    transfer: options.accounts.length
      ? incoming
        ? "Transferência de outra conta"
        : "Transferência para outra conta"
      : undefined,
    entry: one && !early && !closed ? (incoming ? "Receita nova" : "Despesa nova") : undefined,
    offset: options.opposites.length || (!one && total === 0n) ? "Crédito e débito que se anulam" : undefined,
    ignored: "Ignorar",
  };
  // Com dúvida, a pessoa escolhe: só o destino único vem preenchido, e só a opção única vem marcada.
  const likely = new Set(exact.map((e) => e.destination)).size === 1 ? exact[0]!.destination : undefined;
  const [destination, setDestination] = useState<Destination | "">(likely ?? (one || total !== 0n ? "" : "offset"));
  const sure = (kind: Exact["destination"]) =>
    exact.length === 1 && exact[0]!.destination === kind ? [exact[0]!.id] : [];
  const available = Object.fromEntries(Object.entries(labels).filter(([, label]) => label)) as Record<string, string>;
  return (
    <div className="space-y-5">
      {(early || closed) && (
        <Notice>
          {early
            ? `Anterior ao saldo inicial da conta (${formatDate(opened)}): esse dinheiro já está no saldo.`
            : "Esta conta está desativada."}{" "}
          Aqui só dá para ligar ao que já está no {system}, anular ou ignorar.
        </Notice>
      )}
      {!early && one && lines[0]!.postedOn === opened && (
        <Notice>É do dia do saldo inicial da conta. Registre só se esse dinheiro não estava no saldo aprovado.</Notice>
      )}
      <Filter
        label="O que é este dinheiro?"
        emptyLabel="Selecione"
        value={destination}
        onChange={(value) => setDestination(value as Destination | "")}
        options={available}
      />
      {exact.length > 1 && (
        <p className="text-sm text-warning">Há {exact.length} opções com este valor. Escolha a certa.</p>
      )}
      {destination === "match" && (
        <Match
          target={target}
          movements={options.movements}
          total={total}
          initial={sure("match")}
          searchable={!one || cutList("movements")}
        />
      )}
      {destination === "title" && (
        <>
          {cutList("titles") && <Elsewhere target={target} incoming={incoming} what="as contas mais parecidas" />}
          <Titles target={target} titles={options.titles} total={total} initial={sure("title")} />
        </>
      )}
      {destination === "card" && (
        <>
          {cutList("cards") && <Elsewhere target={target} incoming what="os repasses mais parecidos" />}
          <Cards target={target} options={options} total={total} initial={sure("card")} />
        </>
      )}
      {destination === "deposit" && (
        <>
          {cutList("deposits") && (
            <p className="text-sm text-muted-foreground">
              Só os depósitos mais parecidos aparecem aqui. Se não achar, confirme em{" "}
              <Link className={linkClass} href="/financeiro/transferencias">
                Transferências
              </Link>
              , com a data do banco, e volte em “Já está no {system}”.
            </p>
          )}
          <Deposit target={target} deposits={options.deposits} total={total} initial={sure("deposit")} />
        </>
      )}
      {destination === "transfer" && <Transfer target={target} accounts={options.accounts} incoming={incoming} />}
      {destination === "entry" && <Entry target={target} incoming={incoming} />}
      {destination === "offset" && (
        <>
          {cutList("opposites") && (
            <p className="text-sm text-muted-foreground">
              Só os mais próximos aparecem aqui. Para outro, marque os dois na lista e use “Resolver juntos”.
            </p>
          )}
          <Offset target={target} opposites={options.opposites} />
        </>
      )}
      {destination === "ignored" && <Ignore target={target} />}
    </div>
  );
}

/** O caminho para o que não coube na lista: a baixa no Financeiro, com a data do banco, e depois só a ligação. */
function Elsewhere({ target, incoming, what }: { target: Target; incoming: boolean; what: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      Só {what} aparecem aqui. Se não achar, <SettleElsewhere on={target.lines[0]!.postedOn} incoming={incoming} />
    </p>
  );
}
function SettleElsewhere({ on, incoming }: { on: string; incoming: boolean }) {
  const system = useSystemName();
  return (
    <>
      dê a baixa em{" "}
      <Link className={linkClass} href={incoming ? "/financeiro/receber" : "/financeiro/pagar"}>
        {incoming ? "Contas a receber" : "Contas a pagar"}
      </Link>
      , com a data do banco ({formatDate(on)}), e volte em “Já está no {system}”.
    </>
  );
}

/** Quanto foi escolhido e quanto falta para chegar ao valor do banco. */
function Balance({ chosen, total }: { chosen: bigint; total: bigint }) {
  const missing = total - chosen;
  const money = formatMoney(C.centsToMoney(abs(missing)));
  return (
    <p role="status" className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-lg bg-muted/40 p-3 text-sm">
      <span>Escolhido: {chosen === 0n ? "R$ 0,00" : bankMoney(C.centsToMoney(chosen))}</span>
      <span className={missing === 0n ? "font-medium text-success" : "font-medium text-warning"}>
        {missing === 0n
          ? "Igual ao valor do banco"
          : total !== 0n && missing > 0n === total > 0n
            ? `Faltam ${money} para o valor do banco`
            : `Passa ${money} do valor do banco`}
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
  initial,
  searchable,
}: {
  target: Target;
  movements: readonly C.BankReconciliationMovement[];
  total: bigint;
  initial: readonly string[];
  searchable: boolean;
}) {
  const system = useSystemName();
  const { finance } = useCommerce();
  const accountId = target.account.id;
  const [chosen, setChosen] = useState(() => movements.filter((m) => initial.includes(m.id)));
  const [day, setDay] = useState("");
  const [typed, setTyped] = useState("");
  const settled = useDebounced(typed.trim());
  const parsed = brazilianMoneySchema().safeParse(settled);
  const amount = parsed.success ? parsed.data : undefined;
  const on = C.IsoDateSchema.safeParse(day).success ? day : undefined;
  const searching = on !== undefined || amount !== undefined;
  const found = useLoad(
    useCallback(
      async () =>
        on === undefined && amount === undefined
          ? []
          : (await finance.bankMovements({ accountId, from: on, to: on, amount, limit: 100 })).items,
      [finance, accountId, on, amount],
    ),
  );
  const listed = searching ? (found.data ?? []) : movements;
  // O que já foi escolhido continua à vista, mesmo fora da busca.
  const shown = [...chosen.filter((m) => !listed.some((x) => x.id === m.id)), ...listed];
  const sum = cents(sumMoney(chosen.map((m) => m.amount)));
  return (
    <Selection
      resolution={{ kind: "match", movementIds: chosen.map((m) => m.id) }}
      problem={!chosen.length ? `Escolha o lançamento do ${system}.` : sum === total ? null : mismatch}
      label="Conciliar"
      onSave={(value) => target.send(value, "Lançamento conciliado.")}
    >
      {searchable && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Só os lançamentos mais próximos aparecem. Para achar outro, busque pela data ou pelo valor.
          </p>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Filter label={`Data no ${system}`} type="date" value={day} onChange={setDay} />
            <Filter
              label={`Valor no ${system}`}
              value={typed}
              onChange={setTyped}
              error={settled && !parsed.success ? "Informe o valor em reais, no formato 1.234,50." : undefined}
            />
          </div>
        </div>
      )}
      {searching && <LoadState state={found} />}
      {shown.length > 0 ? (
        <Choices
          legend={`Lançamentos do ${system} nesta conta`}
          many
          items={shown.map((m) => ({
            id: m.id,
            title: m.description,
            detail: formatDate(m.businessDate),
            amount: m.amount,
          }))}
          chosen={chosen.map((m) => m.id)}
          onChange={(ids) => setChosen(shown.filter((m) => ids.includes(m.id)))}
        />
      ) : (
        (!searching || found.data) && (
          <p className="text-sm text-muted-foreground">Nenhum lançamento do {system} livre para ligar.</p>
        )
      )}
      <Balance chosen={sum} total={total} />
    </Selection>
  );
}

function Offset({ target, opposites }: { target: Target; opposites: C.BankLineOptions["opposites"] }) {
  const [chosen, setChosen] = useState<string[]>(opposites.length === 1 ? [opposites[0]!.id] : []);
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
  initial,
}: {
  target: Target;
  deposits: readonly C.BankDepositOption[];
  total: bigint;
  initial: string[];
}) {
  const [chosen, setChosen] = useState(initial);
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
  const system = useSystemName();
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
        O outro lado entra no {system} com a mesma data. Se os dois bancos já têm extrato, concilie a outra conta em “Já
        está no {system}”.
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

const openCents = (t: C.BankTitleOption) => abs(cents(t.open));
const MIXED_TITLES = "A baixa junta vale para contas da mesma empresa ou do mesmo fornecedor.";
const titleLine = (id: string) => `lines.${id}`;

/**
 * O formulário guarda uma linha por conta da lista, pelo id: marcar ou desmarcar outra não apaga os juros, o desconto nem as
 * retenções já digitados.
 */
function Titles({
  target,
  titles,
  total,
  initial,
}: {
  target: Target;
  titles: readonly C.BankTitleOption[];
  total: bigint;
  initial: string[];
}) {
  const value = abs(total);
  const [chosen, setChosen] = useState(initial);
  const rows = chosen.map((id) => titles.find((t) => t.id === id)!);
  const mixed = rows.length > 1 && (!rows[0]!.counterpartyId || new Set(rows.map((t) => t.counterpartyId)).size > 1);
  const schema = z.object({ lines: z.record(z.string(), z.unknown()) }).transform((v, ctx) => {
    const refuse = (message: string, path: PropertyKey[] = []) => ctx.addIssue({ code: "custom", path, message });
    if (!rows.length) refuse("Escolha a conta que este dinheiro quitou.");
    if (mixed) refuse(MIXED_TITLES);
    const lines = rows.flatMap((t) => {
      const line = settlementLineFormSchema.safeParse(v.lines[t.id]);
      if (line.success) return [line.data];
      for (const issue of line.error.issues) refuse(issue.message, ["lines", t.id, ...issue.path]);
      return [];
    });
    if (!rows.length || mixed || lines.length < rows.length) return z.NEVER;
    if (sumLines(lines) !== value) {
      refuse(mismatch);
      return z.NEVER;
    }
    const resolution = C.BankResolutionSchema.safeParse({ kind: "settlement", titles: lines, adjustment: null });
    if (resolution.success) return resolution.data;
    for (const { path, message } of resolution.error.issues)
      refuse(message, path[0] === "titles" ? ["lines", rows[Number(path[1])]!.id, ...path.slice(2)] : path);
    return z.NEVER;
  });
  const same = rows.reduce((sum, t) => sum + abs(netOpen(t)), 0n) === value;
  return (
    <SupplyForm
      schema={schema}
      defaults={{
        lines: Object.fromEntries(
          titles.map((t) => [
            t.id,
            {
              titleId: t.id,
              principal: moneyInput(C.centsToMoney(openCents(t))),
              interest: "0,00",
              fine: "0,00",
              discount: "0,00",
              withholdings: withholdingDefaults(t.withholdings),
            },
          ]),
        ),
      }}
      label="Dar baixa e conciliar"
      savedMessage=""
      onSave={async (v) => {
        try {
          await target.send(v, `Baixa de ${plural(rows.length, "conta", "contas")} registrada e conciliada.`);
        } catch (error) {
          throw renamePaths(error, (path) =>
            path.replace(/^titles\.(\d+)/, (whole, i: string) => {
              const row = rows[Number(i)];
              return row ? titleLine(row.id) : whole;
            }),
          );
        }
      }}
    >
      <TitleChoices titles={titles} value={value} chosen={chosen} onChange={setChosen} />
      {mixed && (
        <Notice>
          {MIXED_TITLES} Para as outras,{" "}
          <SettleElsewhere on={target.lines[0]!.postedOn} incoming={rows[0]!.open.startsWith("-") === false} />
        </Notice>
      )}
      {rows.length ? (
        <>
          {rows.map((t, i) => (
            <TitleLine
              key={t.id}
              title={t}
              suffix={rows.length > 1 ? ` · conta ${i + 1}` : ""}
              expanded={!same && !partialOf(t, value, rows.length)}
            />
          ))}
          <LinesBalance ids={chosen} total={value} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Escolha a conta que este dinheiro quitou.</p>
      )}
    </SupplyForm>
  );
}
const sumLines = (lines: readonly z.output<typeof settlementLineFormSchema>[]) =>
  lines.reduce((sum, line) => sum + C.settlementLineCents(line), 0n);
/** Uma conta só e o banco com menos: é uma baixa parcial. */
const partialOf = (t: C.BankTitleOption, value: bigint, count: number) =>
  count === 1 && !t.withholdings.length && value < openCents(t);

function TitleChoices({
  titles,
  value,
  chosen,
  onChange,
}: {
  titles: readonly C.BankTitleOption[];
  value: bigint;
  chosen: string[];
  onChange: (chosen: string[]) => void;
}) {
  const { getValues, setValue } = useFormContext();
  function choose(next: string[]) {
    // O valor da baixa parcial acompanha a escolha, menos quando a pessoa já o mudou.
    for (const t of titles) {
      if (!next.includes(t.id) || !partialOf(t, value, 1)) continue;
      const name = `${titleLine(t.id)}.principal`;
      const full = moneyInput(C.centsToMoney(openCents(t)));
      const part = moneyInput(C.centsToMoney(value));
      if ([full, part].includes(getValues(name))) setValue(name, next.length === 1 ? part : full);
    }
    onChange(next);
  }
  return (
    <Choices
      legend="Contas em aberto"
      many
      items={titles.map((t) => ({ id: t.id, title: titleText(t), detail: titleDetail(t), amount: t.open }))}
      chosen={chosen}
      onChange={choose}
    />
  );
}

function TitleLine({ title: t, suffix, expanded }: { title: C.BankTitleOption; suffix: string; expanded: boolean }) {
  const { control, setValue } = useFormContext();
  const name = titleLine(t.id);
  const parsed = settlementLineFormSchema.safeParse(useWatch({ control, name }));
  const line = parsed.success ? parsed.data : null;
  const payable = t.open.startsWith("-");
  // A devolução e o crédito saem pelo valor, sem juros, desconto nem retenção.
  const plainValue = ["refund", "sale_credit"].includes(t.origin);
  const left = line && cents(line.principal) > 0n ? openCents(t) - cents(line.principal) : 0n;
  const charged = line !== null && [line.interest, line.fine, line.discount].some((v) => cents(v) > 0n);
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-4">
      <legend className="max-w-full px-2 text-sm font-medium [overflow-wrap:anywhere]">{titleText(t)}</legend>
      <Field
        name={`${name}.principal`}
        label={`Valor da baixa${suffix}`}
        type="money"
        help={`Em aberto: ${formatMoney(C.centsToMoney(openCents(t)))}.`}
      />
      {line && left > 0n && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p>Ficam {formatMoney(C.centsToMoney(left))} em aberto nesta conta.</p>
          {!plainValue && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setValue(`${name}.principal`, moneyInput(C.centsToMoney(openCents(t))));
                setValue(`${name}.discount`, moneyInput(C.centsToMoney(cents(line.discount) + left)));
              }}
            >
              Lançar como desconto{suffix}
            </Button>
          )}
        </div>
      )}
      {!plainValue && (
        <>
          <Disclosure title={`Juros, multa ou desconto${suffix}`} open={expanded || charged}>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field name={`${name}.interest`} label={`Juros${suffix}`} type="money" />
              <Field name={`${name}.fine`} label={`Multa${suffix}`} type="money" />
              <Field name={`${name}.discount`} label={`Desconto${suffix}`} type="money" />
            </div>
          </Disclosure>
          {(!payable || t.withholdings.length > 0) && (
            <WithholdingFields
              name={`${name}.withholdings`}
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
}
function LinesBalance({ ids, total }: { ids: readonly string[]; total: bigint }) {
  const { control } = useFormContext();
  const values = useWatch({ control, name: "lines" }) as Record<string, unknown>;
  const parsed = ids.map((id) => settlementLineFormSchema.safeParse(values[id]));
  return parsed.every((p) => p.success) ? <Balance chosen={sumLines(parsed.map((p) => p.data))} total={total} /> : null;
}

/** O repasse: as parcelas do dia, os débitos que a adquirente descontou e, se o valor não fechar, o ajuste com categoria. */
function Cards({
  target,
  options,
  total,
  initial,
}: {
  target: Target;
  options: Options;
  total: bigint;
  initial: readonly string[];
}) {
  const { cards, cardDebits } = options;
  const [chosen, setChosen] = useState<string[]>(
    cards.filter((c) => initial.includes(cardKey(c))).flatMap((c) => c.titles.map((t) => t.id)),
  );
  const [debited, setDebited] = useState<string[]>([]);
  const groupsOf = (ids: readonly string[]) => cards.filter((c) => c.titles.some((t) => ids.includes(t.id)));
  const acquirers = new Set(groupsOf(chosen).map((c) => c.acquirer.id));
  const debitsOf = (ids: ReadonlySet<string>) => cardDebits.filter((d) => ids.size === 1 && ids.has(d.acquirerId));
  const debits = debitsOf(acquirers);
  const sumOf = (rows: readonly C.BankTitleOption[]) => cents(sumMoney(rows.map((t) => t.open)));
  const installments = cards.flatMap((c) => c.titles);
  function choose(next: string[]) {
    setChosen(next);
    // O débito só vem marcado quando fecha a conta sozinho: um deles ou todos.
    const missing = total - sumOf(installments.filter((t) => next.includes(t.id)));
    const open = debitsOf(new Set(groupsOf(next).map((c) => c.acquirer.id)));
    const exact = open.filter((d) => cents(d.open) === missing);
    setDebited(
      exact.length === 1
        ? [exact[0]!.id]
        : missing !== 0n && sumOf(open) === missing
          ? open.map((d) => d.id)
          : debited.filter((id) => open.some((d) => d.id === id)),
    );
  }
  const titles = [
    ...installments.filter((t) => chosen.includes(t.id)),
    ...debits.filter((d) => debited.includes(d.id)),
  ];
  const sum = sumOf(titles);
  const difference = total - sum;
  const schema = z
    .object({ categoryId: z.string(), note: z.string() })
    .superRefine((v, ctx) => {
      if (!chosen.length) ctx.addIssue({ code: "custom", message: "Escolha as parcelas do repasse." });
      if (acquirers.size > 1)
        ctx.addIssue({ code: "custom", message: "Cada repasse é de uma adquirente só. Escolha as parcelas de uma." });
      if (abs(difference) > cents(C.SETTLEMENT_ADJUSTMENT_NOTE_FROM) && v.note.trim().length < 3)
        ctx.addIssue({ code: "custom", path: ["note"], message: "Explique a diferença acima de R$ 1,00" });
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
            const text = (
              <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-4">
                <span className="min-w-0">
                  {label}
                  <span className="block text-xs text-muted-foreground">
                    {plural(card.installments, "parcela", "parcelas")}
                  </span>
                </span>
                <BankAmount value={card.open} />
              </span>
            );
            if (!ids.length)
              return (
                <div key={cardKey(card)} className="space-y-2 p-3 text-sm">
                  <div className="flex">{text}</div>
                  <p className="text-muted-foreground">
                    São mais de {C.MAX_SETTLEMENT_LINES} parcelas: em partes,{" "}
                    <SettleElsewhere on={target.lines[0]!.postedOn} incoming />
                  </p>
                </div>
              );
            return (
              <div key={cardKey(card)} className="space-y-2 p-3 text-sm">
                <label className="flex min-h-11 cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-primary"
                    checked={whole(card)}
                    onChange={() =>
                      choose(whole(card) ? chosen.filter((id) => !ids.includes(id)) : [...new Set([...chosen, ...ids])])
                    }
                  />
                  {text}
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
                      onChange={(next) => choose([...chosen.filter((id) => !ids.includes(id)), ...next])}
                    />
                  </Disclosure>
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
      {debits.length > 0 && (
        <div className="space-y-2">
          <Choices
            legend="Cancelamentos e contestações que a adquirente descontou"
            many
            items={debits.map((d) => ({
              id: d.id,
              title: d.description,
              detail: `${formatDate(d.issuedOn)} · ${d.unitName}`,
              amount: d.open,
            }))}
            chosen={debited}
            onChange={setDebited}
          />
          {options.truncated.includes("cardDebits") && (
            <p className="text-sm text-muted-foreground">Só os débitos mais recentes aparecem aqui.</p>
          )}
        </div>
      )}
      <Balance chosen={sum} total={total} />
      {chosen.length > 0 && difference !== 0n && (
        <CardDifference key={difference < 0n ? "menos" : "mais"} discounted={difference < 0n} />
      )}
    </SupplyForm>
  );
}
function CardDifference({ discounted }: { discounted: boolean }) {
  const { finance } = useCommerce();
  const { setValue } = useFormContext();
  const state = useLoad(useCallback(() => finance.categories({}), [finance]));
  // A categoria de despesa não serve para a diferença a mais, nem a de receita para a menos.
  useEffect(() => setValue("categoryId", ""), [setValue]);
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
/**
 * O que o próprio banco cobra ou paga. O histórico não vira descrição: no PIX e na transferência ele traz o nome de quem pagou.
 */
function bankEntry(memo: string, incoming: boolean): string | null {
  const text = memo.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  if (incoming) return /\b(REND|RENDIMENTOS?|REMUNERACAO)\b/.test(text) ? "Rendimento da conta" : null;
  if (/\b(TAR|TARIFAS?|CESTA|ANUIDADE)\b/.test(text)) return "Tarifa bancária";
  if (/\bIOF\b/.test(text)) return "IOF";
  return /\bJUROS\b/.test(text) ? "Juros bancários" : null;
}
function EntryForm({ target, incoming, options }: { target: Target; incoming: boolean; options: FinanceOptions }) {
  const { session } = useCommerce();
  const { account, lines } = target;
  // Quem lança na conta da unidade tem a permissão nela; a da rede vale para todas as unidades do CNPJ.
  const units = account.unit ? [account.unit] : session.units.filter((u) => u.legalEntityId === account.legalEntity.id);
  const own = bankEntry(lines[0]!.memo, incoming);
  const defaults = useMemo<FieldValues>(
    () => ({
      unitId: (units.find((u) => u.id === session.activeUnitId) ?? units[0])?.id ?? "",
      categoryId: "",
      counterparty: { kind: "other", companyId: "", supplierId: "", name: own ? account.name : "" },
      description: own ?? "",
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
      <Field
        name="description"
        label="Descrição"
        help="Aparece nos relatórios: não escreva nome, CPF nem telefone de paciente."
      />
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
