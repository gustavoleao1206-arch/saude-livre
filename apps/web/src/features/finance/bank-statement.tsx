"use client";
import Link from "next/link";
import { useCallback, useRef, useState, type ChangeEvent } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  Field,
  formatMoney,
  ListState,
  LoadState,
  Modal,
  Notice,
  Stamp,
  SupplyBadge,
  SupplyError,
  useCommerce,
  useCursor,
  useLoad,
} from "@/features/sales/shared";
import { formatDate } from "@/lib/format";
import { BankAmount, BankLineText, bankMoney, Disclosure, linkClass, plural } from "./reconciliation-shared";
import { ResponsiveFinanceTable, unitToday } from "./shared";
import { useSystemName } from "./workspace/rollout";

/*
 * O extrato do banco: o envio com a prévia, a lista do que já veio, a conferência do saldo e o par já feito. As telas de Contas e de
 * Conciliação, na versão nova e na anterior, usam as mesmas peças.
 */
export const signed = (value: string) => (value.startsWith("-") ? bankMoney(value) : formatMoney(value));

/** Banco menos CRM, parte por parte. */
export function Difference({ balance, openedOn }: { balance: C.BankBalanceCheck; openedOn: string | null }) {
  const system = useSystemName();
  const parts = (
    [
      ["Do banco, a conciliar", balance.pendingLines],
      ["Do banco, ignorados", balance.ignoredLines],
      [`Do ${system}, ainda sem o banco`, balance.missingInBank],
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
          <dt>Banco menos {system}</dt>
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

export function StatementList({ accountId }: { accountId: string }) {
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
export function StatementUpload({
  account,
  onUploaded,
  label = "Enviar extrato (OFX)",
}: {
  account: C.BankReconciliationAccount;
  onUploaded: (message: string) => void;
  label?: string;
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
        {label}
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
/** Até mil lançamentos no período do arquivo; acima disso, só a resposta do envio diz quantos se repetiram. */
const REPEATED_PAGES = 10;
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
  const { finance, session, timezone } = useCommerce();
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
  // O que já veio em outro arquivo, com a mesma regra do servidor (menos o número do banco, que a lista não traz).
  const joined = refusal ? null : C.joinBankStatements(ours)!;
  const range = joined && { from: joined.periodStart, to: joined.periodEnd < today ? joined.periodEnd : today };
  const repeated = useLoad(
    useCallback(async () => {
      if (!range || range.from > range.to) return null;
      const known: C.KnownBankLine[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < REPEATED_PAGES; page++) {
        const found = await finance.bankLines({ accountId: account.id, ...range, cursor, limit: 100 });
        known.push(
          ...found.items.map((l) => ({
            fitId: "",
            postedOn: l.postedOn,
            cents: C.moneyToCents(l.amount),
            memo: l.memo,
          })),
        );
        if (!found.nextCursor) {
          const incoming = joined!.lines.filter((l) => l.postedOn <= today);
          const added = C.newBankLines(known, incoming).length;
          return { added, known: incoming.length - added };
        }
        cursor = found.nextCursor;
      }
      return null;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- o arquivo não muda com a prévia aberta
    }, [finance, account.id]),
  );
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
        <>
          {repeated.data && (
            <p role="status" className="rounded-lg bg-info-soft p-3 font-medium">
              {repeated.data.known === 0
                ? "Nenhum lançamento repetido: todos são novos."
                : repeated.data.added === 0
                  ? "Todos os lançamentos já estão aqui. Enviar de novo não muda nada."
                  : `${plural(repeated.data.added, "lançamento novo", "lançamentos novos")}. ${plural(repeated.data.known, "já está aqui e não se repete", "já estão aqui e não se repetem")}.`}
            </p>
          )}
          <p className="text-muted-foreground">
            Os lançamentos que já vieram em outro extrato não se repetem. CPF, e-mail e telefone ficam mascarados.
          </p>
        </>
      )}
      <SupplyError error={error} />
      <Button type="button" loading={busy} disabled={refusal !== null} onClick={() => void send()}>
        Enviar
      </Button>
    </div>
  );
}

/** Onde estornar ou conferir o lançamento do CRM. */
export function MovementLink({ movement: m }: { movement: C.BankReconciliationMovement }) {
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

const undoSchema = z.object({ reason: z.string() }).transform(contractInput(C.BankReconciliationUndoRequestSchema));
export function Reconciliation({ id, canUndo, onUndone }: { id: string; canUndo: boolean; onUndone: () => void }) {
  const { finance } = useCommerce();
  const system = useSystemName();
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
            <section aria-label={`No ${system}`} className="space-y-2">
              <h3 className="font-medium">No {system}</h3>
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
                    ? `Só o par é desfeito. O que está no ${system} continua registrado; para tirar, estorne depois.`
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
