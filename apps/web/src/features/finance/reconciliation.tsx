"use client";
import Link from "next/link";
import { useCallback, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  brazilianMoneySchema,
  CommercePage,
  Field,
  formatMoney,
  ListState,
  LoadState,
  Modal,
  Notice,
  Result,
  Section,
  Stamp,
  SupplyBadge,
  SupplyError,
  useCommerce,
  useCursor,
  useDebounced,
  useLoad,
} from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { CardReceivables, MissingDocuments } from "./reconciliation-reports";
import { ResolveDialog } from "./reconciliation-resolve";
import { BankAmount, BankLineText, bankMoney, Disclosure, linkClass, plural, sumMoney } from "./reconciliation-shared";
import { Filter, ResponsiveFinanceTable, unitToday } from "./shared";

/** Conciliação bancária e de cartões (ADR-0059): o que o banco mostra, o que o CRM registrou e o que falta de cada lado. */
const TABS = { banco: "Banco", cartoes: "Cartões", documentos: "Documentos" } as const;

export function ReconciliationPage({ tab, account }: { tab?: string; account?: string }) {
  const [current, setCurrent] = useState(tab !== undefined && tab in TABS ? tab : "banco");
  return (
    <CommercePage title="Conciliação bancária e cartões" finance permission="finance.read">
      <Tabs value={current} onValueChange={setCurrent}>
        <TabsList aria-label="Conciliação" className="min-h-11 max-w-full">
          {Object.entries(TABS).map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="banco" className="space-y-6 pt-2">
          <Bank initial={account} />
        </TabsContent>
        <TabsContent value="cartoes" className="space-y-6 pt-4">
          <CardReceivables />
        </TabsContent>
        <TabsContent value="documentos" className="space-y-6 pt-4">
          <MissingDocuments />
        </TabsContent>
      </Tabs>
    </CommercePage>
  );
}

function Bank({ initial }: { initial?: string }) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.bankAccounts(), [finance]));
  const [chosen, setChosen] = useState(initial ?? "");
  const accounts = state.data?.items ?? [];
  const account = accounts.find((a) => a.id === chosen) ?? accounts.find((a) => a.pending.count > 0) ?? accounts[0];
  // A conta aberta fica: sem isto, a tela pularia para outra quando as pendências desta acabassem.
  if (account && chosen !== account.id) setChosen(account.id);
  return (
    <>
      <LoadState state={state} />
      {state.data && !account && (
        <EmptyState
          title="Nenhuma conta bancária"
          description="Cadastre a conta do banco em Contas e extratos. A conta da rede só aparece para quem vê o financeiro da rede."
        />
      )}
      {account && (
        <>
          {accounts.length > 1 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Filter
                label="Conta bancária"
                value={account.id}
                onChange={setChosen}
                options={Object.fromEntries(
                  accounts.map((a) => [
                    a.id,
                    `${a.name}${a.pending.count ? ` (${a.pending.count} a conciliar)` : ""}${a.status === "inactive" ? " · desativada" : ""}`,
                  ]),
                )}
              />
            </div>
          )}
          <AccountWorkspace key={account.id} account={account} reload={state.reload} />
        </>
      )}
    </>
  );
}

const SITUATIONS = {
  pending: "A conciliar",
  crm: "Só no CRM",
  reconciled: "Conciliados",
  ignored: "Ignorados",
} as const;
type Situation = keyof typeof SITUATIONS;

function AccountWorkspace({ account, reload }: { account: C.BankReconciliationAccount; reload: () => void }) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState("");
  const [situation, setSituation] = useState<Situation>("pending");
  const refresh = useCallback(() => {
    setRevision((n) => n + 1);
    reload();
  }, [reload]);
  const done = useCallback(
    (message: string) => {
      setResult(message);
      refresh();
    },
    [refresh],
  );
  return (
    <>
      <Result focusKey={result && `${revision}:${result}`}>{result}</Result>
      <Overview account={account} onSituation={setSituation} onUploaded={done} revision={revision} />
      {account.canWrite && account.pending.count > 0 && (
        <Suggestions key={`suggestions:${revision}`} account={account} onDone={done} onStale={refresh} />
      )}
      <Entries
        account={account}
        revision={revision}
        situation={situation}
        onSituation={setSituation}
        onDone={done}
        onStale={refresh}
      />
    </>
  );
}

// ---------------------------------------------------------------- resumo e extrato

function Tile({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/40 p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
      <dd className="mt-1 text-sm text-muted-foreground">{children}</dd>
    </div>
  );
}

function Overview({
  account,
  onSituation,
  onUploaded,
  revision,
}: {
  account: C.BankReconciliationAccount;
  onSituation: (value: Situation) => void;
  onUploaded: (message: string) => void;
  revision: number;
}) {
  const { pending, missingInBank, coverage, balance } = account;
  const days = ({ from, to }: { from: string; to: string }) =>
    from === to ? formatDate(from) : `${formatDate(from)} a ${formatDate(to)}`;
  return (
    <Section title={account.name}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="min-w-0 text-sm text-muted-foreground">
          {account.legalEntity.name}
          {account.unit ? ` · ${account.unit.name}` : ""}
          {coverage ? ` · Extrato de ${days(coverage)}` : " · Nenhum extrato enviado"}
        </p>
        {account.canWrite && <StatementUpload account={account} onUploaded={onUploaded} />}
      </div>
      {!!coverage?.gaps.length && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          Falta o extrato de {coverage.gaps.slice(0, 3).map(days).join(", ")}
          {coverage.gaps.length > 3 ? ` e de mais ${coverage.gaps.length - 3} períodos` : ""}.
        </p>
      )}
      {coverage && (
        <>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Tile label="A conciliar" value={String(pending.count)}>
              {pending.count
                ? [
                    pending.inflow !== "0.00" && `${bankMoney(pending.inflow)} em entradas`,
                    pending.outflow !== "0.00" && `${bankMoney(`-${pending.outflow}`)} em saídas`,
                  ]
                    .filter(Boolean)
                    .join(" e ")
                : "Todo o extrato enviado tem destino"}
            </Tile>
            <Tile label="Só no CRM" value={String(missingInBank.count)}>
              {missingInBank.count ? (
                <button type="button" className={linkClass} onClick={() => onSituation("crm")}>
                  Ver {plural(missingInBank.count, "lançamento", "lançamentos")} que o banco não mostrou
                </button>
              ) : (
                "Nos dias com extrato, o banco mostrou tudo"
              )}
            </Tile>
            {balance && (
              <Tile
                label={`Diferença de saldo em ${formatDate(balance.on)}`}
                value={C.moneyToCents(balance.difference) === 0n ? "R$ 0,00" : bankMoney(balance.difference)}
              >
                Banco {signed(balance.bank)} · CRM {signed(balance.crm)}
              </Tile>
            )}
          </dl>
          {balance && C.moneyToCents(balance.difference) !== 0n && (
            <Difference balance={balance} openedOn={account.openedOn} />
          )}
          <Statements key={revision} accountId={account.id} />
        </>
      )}
    </Section>
  );
}
const signed = (value: string) => (value.startsWith("-") ? bankMoney(value) : formatMoney(value));

/** Banco menos CRM, parte por parte. */
function Difference({ balance, openedOn }: { balance: C.BankBalanceCheck; openedOn: string | null }) {
  const parts = (
    [
      ["Do banco, a conciliar", balance.pendingLines],
      ["Do banco, ignorados", balance.ignoredLines],
      ["Do CRM, ainda sem o banco", balance.missingInBank],
      ["Conciliados com datas diferentes", balance.otherDates],
      ["Sem explicação", balance.unexplained],
    ] as const
  ).filter(([, value]) => C.moneyToCents(value) !== 0n);
  return (
    <Disclosure title="De onde vem a diferença" open={C.moneyToCents(balance.unexplained) !== 0n}>
      <dl className="divide-y">
        {parts.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{bankMoney(value)}</dd>
          </div>
        ))}
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 font-semibold">
          <dt>Banco menos CRM</dt>
          <dd className="tabular-nums">{bankMoney(balance.difference)}</dd>
        </div>
      </dl>
      {C.moneyToCents(balance.unexplained) !== 0n && (
        <p className="pt-2 text-warning">
          {openedOn ? (
            `A parte sem explicação vem do saldo inicial da conta, que vale desde ${formatDate(openedOn)}, ou de dias sem extrato. Confira os dois.`
          ) : (
            <>
              Esta conta não tem{" "}
              <Link className={linkClass} href="/financeiro/saldo-inicial">
                saldo inicial
              </Link>{" "}
              aprovado. O dinheiro que já estava nela aparece aqui.
            </>
          )}
        </p>
      )}
    </Disclosure>
  );
}

function Statements({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure title="Extratos enviados" onToggle={setOpen}>
      {open && <StatementList accountId={accountId} />}
    </Disclosure>
  );
}
function StatementList({ accountId }: { accountId: string }) {
  const { finance } = useCommerce();
  const list = useCursor(
    useCallback((cursor?: string) => finance.bankStatements({ accountId, cursor, limit: 20 }), [finance, accountId]),
  );
  return (
    <div className="space-y-3">
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Extratos enviados"
          labels={["Período", "Lançamentos", "Saldo no banco", "Enviado por"]}
        >
          {list.items.map((s) => (
            <tr key={s.id}>
              <td>
                {formatDate(s.periodStart)} a {formatDate(s.periodEnd)}
              </td>
              <td>
                {s.lines} no arquivo, {s.added} {s.added === 1 ? "novo" : "novos"}
              </td>
              <td className="tabular-nums">
                {s.balance ? `${signed(s.balance.amount)} em ${formatDate(s.balance.on)}` : "—"}
              </td>
              <td>
                <Stamp value={s.imported} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={{ title: "Nenhum extrato", description: "Envie o primeiro arquivo OFX do banco." }}
      />
    </div>
  );
}

/** Lê o arquivo no navegador, mostra o que tem nele e só envia depois da confirmação. */
function StatementUpload({
  account,
  onUploaded,
}: {
  account: C.BankReconciliationAccount;
  onUploaded: (message: string) => void;
}) {
  const { finance } = useCommerce();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ file: File; statements: C.BankStatementFile[] } | null>(null);
  const [problem, setProblem] = useState("");
  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setProblem("");
    if (file.size > C.BANK_STATEMENT_MAX_BYTES) {
      setProblem(C.BANK_STATEMENT_FILE_PROBLEM_LABELS.too_large);
      return;
    }
    const result = C.readBankStatement(new Uint8Array(await file.arrayBuffer()));
    if (result.ok) setPreview({ file, statements: result.statements });
    else setProblem(C.BANK_STATEMENT_FILE_PROBLEM_LABELS[result.problem]);
  }
  return (
    <>
      <Button type="button" onClick={() => input.current?.click()}>
        Enviar extrato (OFX)
      </Button>
      <input
        ref={input}
        type="file"
        className="hidden"
        hidden
        accept=".ofx,application/x-ofx"
        aria-label="Arquivo do extrato"
        onChange={(event) => void read(event)}
      />
      {problem && (
        <p role="alert" className="w-full rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
          {problem}
        </p>
      )}
      {preview && (
        <Modal
          title="Enviar extrato"
          description={`${account.name} · ${account.legalEntity.name}`}
          onClose={() => setPreview(null)}
        >
          <UploadPreview
            account={account}
            name={preview.file.name}
            statements={preview.statements}
            onSend={async () => {
              const sent = await finance.uploadBankStatement(account.id, preview.file);
              setPreview(null);
              onUploaded(uploadedMessage(sent));
            }}
          />
        </Modal>
      )}
    </>
  );
}
function uploadedMessage(sent: C.BankStatementUploaded) {
  if (!sent.created) return "Este arquivo já tinha sido enviado. Nada mudou.";
  if (!sent.added) return "Extrato enviado. Todos os lançamentos já estavam aqui.";
  const before = sent.beforeOpening
    ? ` ${plural(sent.beforeOpening, "é de até o dia do saldo inicial e entrou como ignorado", "são de até o dia do saldo inicial e entraram como ignorados")}.`
    : "";
  return `Extrato enviado: ${plural(sent.added, "lançamento novo", "lançamentos novos")}.${before}`;
}
const STATEMENT_OF_OTHERS = {
  bank: "É de outro banco",
  account: "A agência ou o número da conta é diferente do cadastro",
} as const;
function UploadPreview({
  account,
  name,
  statements,
  onSend,
}: {
  account: C.BankReconciliationAccount;
  name: string;
  statements: readonly C.BankStatementFile[];
  onSend: () => Promise<void>;
}) {
  const { session, timezone } = useCommerce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const today = unitToday(session.units.find((u) => u.id === account.unit?.id)?.timezone ?? timezone);
  const registered = !!account.bankCode && !!account.accountNumber;
  const others = statements.map((s) => (registered ? C.bankStatementMismatch(s, account) : null));
  const ours = statements.filter((_, i) => others[i] === null);
  // As mesmas recusas do servidor, antes do envio.
  const refusal = !registered
    ? "Complete o banco, a agência e o número desta conta em Contas e extratos antes de enviar o extrato."
    : !ours.length
      ? "Este extrato não é desta conta. Confira a conta escolhida e o cadastro dela em Contas e extratos."
      : !C.joinBankStatements(ours)
        ? C.BANK_STATEMENT_GAP_MESSAGE
        : null;
  async function send() {
    if (busy || refusal) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSend();
    } catch (error) {
      setError(error);
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <p className="[overflow-wrap:anywhere]">{name}</p>
      {statements.map((s, i) => {
        const lines = s.lines.filter((l) => l.postedOn <= today);
        const future = s.lines.length - lines.length;
        const before = account.openedOn ? lines.filter((l) => l.postedOn <= account.openedOn!).length : 0;
        const total = (sign: 1n | -1n) =>
          C.centsToMoney(lines.reduce((sum, l) => (l.cents * sign > 0n ? sum + l.cents * sign : sum), 0n));
        const other = others[i];
        return (
          <div key={i} className="space-y-2 rounded-lg border px-4 py-2">
            {other && (
              <p className="pt-2 font-medium text-warning">
                {STATEMENT_OF_OTHERS[other]}
                {ours.length ? ": este extrato fica de fora." : "."}
              </p>
            )}
            <dl className="divide-y">
              {[
                [
                  "Conta no arquivo",
                  [s.bankId && `Banco ${s.bankId}`, s.branch && `ag. ${s.branch}`, s.accountNumber]
                    .filter(Boolean)
                    .join(" · ") || "Não informada",
                ],
                ["Período", `${formatDate(s.periodStart)} a ${formatDate(s.periodEnd)}`],
                ["Lançamentos", String(lines.length)],
                ...(future ? [["Com data futura, ficam de fora", String(future)]] : []),
                ...(before ? [["Até o saldo inicial, entram como ignorados", String(before)]] : []),
                ["Entradas", total(1n) === "0.00" ? "R$ 0,00" : bankMoney(total(1n))],
                ["Saídas", total(-1n) === "0.00" ? "R$ 0,00" : bankMoney(`-${total(-1n)}`)],
                ...(s.balance
                  ? [["Saldo no banco", `${signed(C.centsToMoney(s.balance.cents))} em ${formatDate(s.balance.on)}`]]
                  : []),
              ].map(([label, value]) => (
                <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
      {refusal ? (
        <Notice>{refusal}</Notice>
      ) : (
        <p className="text-muted-foreground">
          Os lançamentos que já vieram em outro extrato não se repetem. CPF, e-mail e telefone ficam mascarados.
        </p>
      )}
      <SupplyError error={error} />
      <Button type="button" loading={busy} disabled={refusal !== null} onClick={() => void send()}>
        Enviar
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- sugestões

const SUGGESTION_EFFECT: Record<C.BankSuggestion["kind"], string> = {
  movement: "Já está no CRM",
  deposit: "Confirma o depósito",
  card: "Dá baixa no repasse",
  title: "Dá baixa na conta",
};

/** O que a baixa quita e o que fica retido, quando o banco mostra menos do que a conta. */
function withheldText(suggestion: C.BankSuggestion): string | null {
  if (suggestion.resolution.kind !== "settlement") return null;
  const { titles } = suggestion.resolution;
  const withheld = sumMoney(titles.map((t) => t.withheld));
  return withheld === "0.00"
    ? null
    : `Quita ${formatMoney(sumMoney(titles.map((t) => t.principal)))}, com ${formatMoney(withheld)} de retenção na fonte`;
}

function Suggestions({
  account,
  onDone,
  onStale,
}: {
  account: C.BankReconciliationAccount;
  onDone: (message: string) => void;
  onStale: () => void;
}) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.bankSuggestions(account.id), [finance, account.id]));
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const list = state.data;
  if (!list) return state.error ? <SupplyError error={state.error} reload={state.reload} /> : null;
  if (!list.total) return null;
  return (
    <section
      aria-label="Sugestões"
      className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-info/40 bg-info-soft p-4 text-sm text-info"
    >
      <p className="min-w-0">
        {list.total === 1
          ? "1 lançamento do banco tem par certo no CRM."
          : `${list.total} lançamentos do banco têm par certo no CRM.`}{" "}
        Confira antes de conciliar.
      </p>
      <Button type="button" onClick={() => setOpen(true)}>
        Conferir {plural(list.total, "sugestão", "sugestões")}
      </Button>
      {open && (
        <Modal
          title="Sugestões de conciliação"
          description={account.name}
          onClose={() => {
            setOpen(false);
            // O par recusado pode ter mudado de situação enquanto a tela estava aberta.
            if (refused) onStale();
          }}
        >
          <SuggestionReview list={list} accountId={account.id} onDone={onDone} onRefused={() => setRefused(true)} />
        </Modal>
      )}
    </section>
  );
}
function SuggestionReview({
  list,
  accountId,
  onDone,
  onRefused,
}: {
  list: C.BankSuggestionList;
  accountId: string;
  onDone: (message: string) => void;
  onRefused: () => void;
}) {
  const { finance } = useCommerce();
  const id = useId();
  const [chosen, setChosen] = useState(() => list.items.map((s) => s.line.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [refused, setRefused] = useState<Record<string, string>>({});
  const items = list.items.filter((s) => chosen.includes(s.line.id));
  async function send() {
    if (busy || !items.length) return;
    setBusy(true);
    setError(undefined);
    setRefused({});
    try {
      await finance.reconcileBank({
        accountId,
        items: items.map((s) => ({ lineIds: [s.line.id], resolution: s.resolution })),
      });
      onDone(plural(items.length, "lançamento conciliado.", "lançamentos conciliados."));
    } catch (error) {
      onRefused();
      setError(error);
      // O erro traz a posição do item; mostra no par que não passou.
      const found = error instanceof ProblemError ? (error.problem.errors ?? []) : [];
      setRefused(
        Object.fromEntries(
          found.flatMap((e) => {
            const line = items[Number(/^items\.(\d+)/.exec(e.path)?.[1] ?? -1)]?.line.id;
            return line ? [[line, e.message]] : [];
          }),
        ),
      );
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <ul className="max-h-[50dvh] divide-y overflow-y-auto rounded-lg border">
        {list.items.map((s) => (
          <li key={s.line.id} className="p-3">
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                aria-invalid={refused[s.line.id] ? true : undefined}
                aria-describedby={refused[s.line.id] ? `${id}-${s.line.id}` : undefined}
                className="mt-1 size-4 shrink-0 accent-primary"
                checked={chosen.includes(s.line.id)}
                disabled={busy}
                onChange={() =>
                  setChosen((ids) =>
                    ids.includes(s.line.id) ? ids.filter((id) => id !== s.line.id) : [...ids, s.line.id],
                  )
                }
              />
              <span className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
                <BankLineText line={s.line} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block">{s.label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {SUGGESTION_EFFECT[s.kind]} · {formatDate(s.on)}
                  </span>
                  {withheldText(s) && <span className="block text-xs text-muted-foreground">{withheldText(s)}</span>}
                </span>
                <span className="sm:text-right">
                  <BankAmount value={s.line.amount} />
                </span>
              </span>
            </label>
            {refused[s.line.id] && (
              <p id={`${id}-${s.line.id}`} className="mt-2 pl-7 text-danger">
                Este par não passou: {refused[s.line.id]} Desmarque para seguir.
              </p>
            )}
          </li>
        ))}
      </ul>
      {list.total > list.items.length && (
        <p className="text-muted-foreground">
          Mostrando {list.items.length} de {list.total}. Os outros aparecem depois desta confirmação.
        </p>
      )}
      <SupplyError error={error} />
      <Button type="button" loading={busy} disabled={!items.length} onClick={() => void send()}>
        Conciliar {plural(items.length, "lançamento", "lançamentos")}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- lançamentos

const emptyLines: Record<Situation, { title: string; description: string }> = {
  pending: { title: "Nada a conciliar", description: "Todos os lançamentos deste filtro têm destino." },
  crm: {
    title: "Nada só no CRM",
    description: "Nos dias com extrato, o banco mostrou tudo o que foi registrado no CRM.",
  },
  reconciled: { title: "Nenhum lançamento conciliado", description: "Concilie os lançamentos em A conciliar." },
  ignored: { title: "Nenhum lançamento ignorado", description: "Os lançamentos deixados de fora aparecem aqui." },
};

function Entries({
  account,
  revision,
  situation,
  onSituation,
  onDone,
  onStale,
}: {
  account: C.BankReconciliationAccount;
  revision: number;
  situation: Situation;
  onSituation: (value: Situation) => void;
  onDone: (message: string) => void;
  onStale: () => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [typed, setTyped] = useState("");
  const settled = useDebounced(typed.trim());
  const parsed = brazilianMoneySchema().safeParse(settled);
  const amount = parsed.success ? parsed.data : undefined;
  const valid = (on: string) => (C.IsoDateSchema.safeParse(on).success ? on : undefined);
  const inverted = !!valid(from) && !!valid(to) && from > to;
  const filter = { accountId: account.id, from: valid(from), to: inverted ? undefined : valid(to), amount };
  const List = situation === "crm" ? CrmOnly : BankLines;
  return (
    <Section title="Lançamentos">
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter
          label="Situação"
          value={situation}
          onChange={(value) => onSituation(value as Situation)}
          options={SITUATIONS}
        />
        <Filter label="De" type="date" value={from} onChange={setFrom} />
        <Filter
          label="Até"
          type="date"
          value={to}
          onChange={setTo}
          error={inverted ? "O fim do período precisa ser igual ou posterior ao início." : undefined}
        />
        <Filter
          label="Valor"
          value={typed}
          onChange={setTyped}
          error={settled && !parsed.success ? "Informe o valor em reais, no formato 1.234,50." : undefined}
        />
      </div>
      <List
        key={JSON.stringify([situation, revision, filter])}
        account={account}
        situation={situation}
        from={filter.from}
        to={filter.to}
        amount={filter.amount}
        onDone={onDone}
        onStale={onStale}
      />
    </Section>
  );
}
interface ListProps {
  account: C.BankReconciliationAccount;
  situation: Situation;
  from?: string;
  to?: string;
  amount?: string;
  onDone: (message: string) => void;
  onStale: () => void;
}

function BankLines({ account, situation, from, to, amount, onDone, onStale }: ListProps) {
  const { finance } = useCommerce();
  const status = situation as C.BankLineStatus;
  const list = useCursor(
    useCallback(
      (cursor?: string) => finance.bankLines({ accountId: account.id, status, from, to, amount, cursor, limit: 50 }),
      [finance, account.id, status, from, to, amount],
    ),
  );
  const [chosen, setChosen] = useState<string[]>([]);
  const [resolving, setResolving] = useState<C.BankStatementLine[]>();
  const [open, setOpen] = useState<C.BankStatementLine>();
  const pending = situation === "pending";
  const selectable = pending && account.canWrite;
  const selected = list.items.filter((l) => chosen.includes(l.id));
  return (
    <>
      {selectable && list.items.length > 1 && (
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 text-sm">
          <p role="status" className={selected.length ? "font-medium" : "text-muted-foreground"}>
            {selected.length
              ? `${plural(selected.length, "escolhido", "escolhidos")} · soma ${signed(sumMoney(selected.map((l) => l.amount)))}`
              : "Marque dois ou mais para resolver juntos."}
          </p>
          {selected.length > 1 && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => setResolving(selected)}>
                Resolver juntos
              </Button>
              <Button type="button" variant="outline" onClick={() => setChosen([])}>
                Limpar escolha
              </Button>
            </div>
          )}
        </div>
      )}
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption={`Lançamentos do banco: ${SITUATIONS[situation].toLocaleLowerCase("pt-BR")}`}
          labels={["Lançamento", "Valor", ...(pending ? [] : ["Destino"]), "Ações"]}
        >
          {list.items.map((line) => {
            const name = `${line.memo || "lançamento sem histórico"}, ${formatDate(line.postedOn)}`;
            return (
              <tr key={line.id}>
                <td>
                  <span className="flex items-start gap-3">
                    {selectable && (
                      <label className="-my-3 -mr-3 -ml-3 grid size-11 shrink-0 cursor-pointer place-items-center">
                        <input
                          type="checkbox"
                          aria-label={`Escolher ${name}`}
                          className="size-4 accent-primary"
                          checked={chosen.includes(line.id)}
                          onChange={() =>
                            setChosen((ids) =>
                              ids.includes(line.id) ? ids.filter((id) => id !== line.id) : [...ids, line.id],
                            )
                          }
                        />
                      </label>
                    )}
                    <BankLineText line={line} />
                  </span>
                </td>
                <td>
                  <BankAmount value={line.amount} />
                </td>
                {!pending && (
                  <td>
                    <span className="block">
                      {line.reconciliation
                        ? line.reconciliation.ignoreReason
                          ? C.BANK_IGNORE_REASON_LABELS[line.reconciliation.ignoreReason]
                          : C.BANK_RECONCILIATION_KIND_LABELS[line.reconciliation.kind]
                        : C.BANK_IGNORE_REASON_LABELS.before_opening}
                    </span>
                    {line.reconciliation?.note && (
                      <span className="block text-xs text-muted-foreground">{line.reconciliation.note}</span>
                    )}
                  </td>
                )}
                <td>
                  {line.reconciliation ? (
                    <Button type="button" variant="outline" aria-label={`Ver ${name}`} onClick={() => setOpen(line)}>
                      Ver
                    </Button>
                  ) : account.canWrite ? (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={`Resolver ${name}`}
                      onClick={() => setResolving([line])}
                    >
                      Resolver
                    </Button>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            );
          })}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={
          account.coverage
            ? emptyLines[situation]
            : { title: "Nenhum extrato enviado", description: "Baixe o extrato em OFX no site do banco e envie aqui." }
        }
      />
      {resolving && (
        <ResolveDialog
          account={account}
          lines={resolving}
          onClose={(stale) => {
            setResolving(undefined);
            if (stale) onStale();
          }}
          onDone={(message) => {
            setResolving(undefined);
            onDone(message);
          }}
        />
      )}
      {open?.reconciliation && (
        <Modal title="Conciliação" description={account.name} onClose={() => setOpen(undefined)}>
          <Reconciliation
            id={open.reconciliation.id}
            canUndo={account.canWrite}
            onUndone={() => {
              setOpen(undefined);
              onDone("Conciliação desfeita. O lançamento do banco voltou para A conciliar.");
            }}
          />
        </Modal>
      )}
    </>
  );
}

/** Onde estornar ou conferir o lançamento do CRM. */
function MovementLink({ movement: m }: { movement: C.BankReconciliationMovement }) {
  const href = m.settlementBatchId
    ? `/financeiro/baixas/${m.settlementBatchId}`
    : m.transferId
      ? `/financeiro/transferencias#transfer-${m.transferId}`
      : null;
  if (!href) return <span>{m.description}</span>;
  return (
    <Link className={linkClass} href={href}>
      {m.description}
    </Link>
  );
}

function CrmOnly({ account, from, to, amount }: ListProps) {
  const { finance } = useCommerce();
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        finance.bankMovements({ accountId: account.id, covered: "true", from, to, amount, cursor, limit: 50 }),
      [finance, account.id, from, to, amount],
    ),
  );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        O CRM registrou, mas o extrato desses dias não mostra. Confira a data e o valor, ou estorne o que não aconteceu.
      </p>
      {!!list.items.length && (
        <ResponsiveFinanceTable caption="Lançamentos só no CRM" labels={["Lançamento", "Tipo", "Valor"]}>
          {list.items.map((m) => (
            <tr key={m.id}>
              <td>
                <span className="block [overflow-wrap:anywhere]">
                  <MovementLink movement={m} />
                </span>
                <span className="block text-xs text-muted-foreground">{formatDate(m.businessDate)}</span>
              </td>
              <td>{C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]}</td>
              <td>
                <BankAmount value={m.amount} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState list={list} empty={emptyLines.crm} />
    </>
  );
}

const undoSchema = z.object({ reason: z.string() }).transform(contractInput(C.BankReconciliationUndoRequestSchema));
function Reconciliation({ id, canUndo, onUndone }: { id: string; canUndo: boolean; onUndone: () => void }) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.bankReconciliation(id), [finance, id]));
  const r = state.data;
  return (
    <div className="space-y-5 text-sm">
      <LoadState state={state} />
      {r && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SupplyBadge>{C.BANK_RECONCILIATION_KIND_LABELS[r.kind]}</SupplyBadge>
            <span className="text-muted-foreground">
              <Stamp value={r.created} />
            </span>
          </div>
          {r.ignoreReason && (
            <p>
              {C.BANK_IGNORE_REASON_LABELS[r.ignoreReason]}
              {r.note ? `: ${r.note}` : ""}
            </p>
          )}
          <section aria-label="No banco" className="space-y-2">
            <h3 className="font-medium">No banco</h3>
            <ul className="divide-y rounded-lg border">
              {r.lines.map((line) => (
                <li key={line.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-3">
                  <BankLineText line={line} />
                  <BankAmount value={line.amount} />
                </li>
              ))}
            </ul>
          </section>
          {!!r.movements.length && (
            <section aria-label="No CRM" className="space-y-2">
              <h3 className="font-medium">No CRM</h3>
              <ul className="divide-y rounded-lg border">
                {r.movements.map((m) => (
                  <li key={m.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-3">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <MovementLink movement={m} />
                      <span className="block text-xs text-muted-foreground">{formatDate(m.businessDate)}</span>
                    </span>
                    <BankAmount value={m.amount} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {canUndo && !r.undone && (
            <Disclosure title="Desfazer esta conciliação">
              <div className="space-y-4">
                <p className="text-muted-foreground">
                  {r.movements.length
                    ? "Só o par é desfeito. O que está no CRM continua registrado; para tirar, estorne depois."
                    : "O lançamento do banco volta para A conciliar."}
                </p>
                <SupplyForm
                  schema={undoSchema}
                  defaults={{ reason: "" }}
                  label="Desfazer"
                  savedMessage=""
                  onSave={async (value) => {
                    await finance.undoBankReconciliation(r.id, value);
                    onUndone();
                  }}
                >
                  <Field name="reason" label="Motivo" type="textarea" />
                </SupplyForm>
              </div>
            </Disclosure>
          )}
        </>
      )}
    </div>
  );
}
