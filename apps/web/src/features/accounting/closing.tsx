"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/features/purchases/money";
import { dateTime, Field, Modal, Notice, SupplyBadge, SupplyError, useLoad } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { LoadState, Result, Section } from "@/features/stock/shared";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { ReasonDialog } from "./reason-dialog";
import { AccountingPage, linkClass, monthLabel, signedMoney, useAccounting } from "./shared";

export function ClosingPage() {
  return (
    <AccountingPage
      title="Fechamento do mês"
      description="O que falta resolver e o histórico dos meses fechados, para a rede inteira"
      permission="accounting.read"
    >
      <Closing />
    </AccountingPage>
  );
}

type Action =
  | { kind: "close" }
  | { kind: "waive"; titleId: string; label: string }
  | { kind: "reopen"; closing: C.AccountingClosing };

function Closing() {
  const { api, can } = useAccounting();
  const state = useLoad(useCallback(() => api.closings(), [api]));
  // A ação já devolve a situação nova: a tela não busca de novo.
  const [fresh, setFresh] = useState<C.AccountingClosingOverview>();
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState({ text: "", key: 0 });
  const overview = fresh ?? state.data;
  if (!overview) return <LoadState state={state} />;
  const reload = () => {
    setFresh(undefined);
    state.reload();
  };
  const done = (next: C.AccountingClosingOverview, text: string) => {
    setFresh(next);
    setAction(undefined);
    setNotice({ text, key: Date.now() });
  };
  const blocking = overview.issues.filter((i) => i.severity === "blocking");
  const warnings = overview.issues.filter((i) => i.severity === "warning");
  const month = monthLabel(overview.month);
  return (
    <>
      <Result focusKey={notice.key || undefined}>{notice.text}</Result>
      <Section title={`Mês a fechar: ${month}`}>
        {overview.state === "running" && (
          <Notice>
            O mês ainda não terminou. Você já pode adiantar as pendências, e o fechamento abre depois dele.
          </Notice>
        )}
        {overview.state === "blocked" && (
          <Notice>
            {blocking.length === 1 ? "Uma pendência impede" : `${blocking.length} pendências impedem`} o fechamento.
          </Notice>
        )}
        {overview.state === "ready" && (
          <p className="text-sm">
            {warnings.length
              ? "Nada impede o fechamento. Confira os avisos antes de continuar."
              : "Nada impede o fechamento."}
          </p>
        )}
        {can("accounting.close") && overview.state === "ready" && (
          <Button onClick={() => setAction({ kind: "close" })}>Fechar {month}</Button>
        )}
      </Section>
      {!!blocking.length && (
        <Issues
          title="Impedem o fechamento"
          issues={blocking}
          onWaive={
            can("accounting.manage") ? (titleId, label) => setAction({ kind: "waive", titleId, label }) : undefined
          }
        />
      )}
      {!!warnings.length && <Issues title="Avisos" issues={warnings} />}
      {!!overview.waivers.length && (
        <Waivers
          waivers={overview.waivers}
          onRevoked={(next) => done(next, "Dispensa desfeita: a despesa volta a pedir o documento.")}
        />
      )}
      <History
        closings={overview.closings}
        onReopen={can("accounting.close") ? (closing) => setAction({ kind: "reopen", closing }) : undefined}
      />
      {action?.kind === "close" && (
        <CloseDialog
          month={overview.month}
          warnings={warnings}
          onClose={() => setAction(undefined)}
          onReload={reload}
          onDone={(next) => done(next, `${month[0]!.toUpperCase()}${month.slice(1)} fechado.`)}
        />
      )}
      {action?.kind === "waive" && (
        <ReasonDialog
          title="Dispensar o documento"
          description={`${action.label}: a despesa entra no mês sem documento fiscal, e o motivo fica gravado.`}
          label="Dispensar"
          schema={C.AccountingDocumentWaiverCreateRequestSchema.pick({ reason: true })}
          onClose={() => setAction(undefined)}
          onSave={async (reason) =>
            done(await api.waiveDocument({ titleId: action.titleId, reason }), "Documento dispensado.")
          }
        />
      )}
      {action?.kind === "reopen" && (
        <ReasonDialog
          title={`Reabrir ${monthLabel(action.closing.month)}`}
          description="Os lançamentos do fechamento ficam no histórico e deixam de valer. O mês volta a ser calculado."
          label="Reabrir o mês"
          schema={C.AccountingClosingReopenRequestSchema}
          onClose={() => setAction(undefined)}
          onSave={async (reason) => done(await api.reopen(action.closing.id, { reason }), "Mês reaberto.")}
        />
      )}
    </>
  );
}

const HELP: Partial<Record<C.AccountingClosingIssueKey, string>> = {
  titles_to_review: "A conta a conferir ainda não entrou na contabilidade.",
  unclassified: "Escolha a conta contábil da categoria em Plano de contas, na aba Vínculos.",
  missing_documents: "Informe o número do documento na conta ou dispense com o motivo.",
  open_cash_sessions: "Feche o caixa na unidade.",
  cash_mismatch: "O saldo da contabilidade não bate com o do Financeiro. Avise o suporte antes de fechar.",
  sales_without_note: "Há receita no mês sem NFS-e autorizada.",
  doses_without_cost: "O custo entra como ajuste quando for informado em Custo médio.",
  assets_to_register: "Cadastre o bem em Imobilizado para a depreciação entrar no mês.",
  assets_over_purchase:
    "A conta a pagar foi cancelada, mudou de categoria ou diminuiu depois do cadastro. Corrija o custo do bem ou cancele o cadastro.",
  assets_outside_purchases:
    "O valor não vira bem e não deprecia. Ligue a categoria a uma conta de despesa em Plano de contas, na aba Vínculos.",
  purchases_to_match: "Compra sem entrada no estoque, ou entrada sem conta a pagar.",
  losses_without_report: "Ficam indedutíveis até a conferência do laudo em Perdas de vacina.",
  tax_assessment_open: "Feche a apuração de CBS e IBS do mês para o imposto entrar na contabilidade.",
  cash_in_transit: "Depósito ou sangria sem confirmação até o fim do mês.",
  bank_unreconciled: "Lançamento do banco sem destino pode ser despesa ou receita que ainda falta no mês.",
  bank_statement_missing: "Envie o extrato dos dias que faltam em Conciliação bancária e cartões.",
};
type Item = C.AccountingClosingIssue["items"][number];
const hrefOf = (key: C.AccountingClosingIssueKey, item: Item): string | null => {
  if (key === "assets_to_register" || key === "assets_over_purchase") return "/contabil/imobilizado";
  if (item.target === "cash_session") return "/caixa";
  if (item.target === "disposal") return "/contabil/perdas";
  if (item.target === "assessment") return "/fiscal/apuracao";
  if (item.target === "account") return "/contabil/plano-de-contas?aba=vinculos";
  if (!item.id) return null;
  if (item.target === "title") return `/financeiro/titulos/${item.id}`;
  if (item.target === "sale") return `/vendas/${item.id}`;
  if (item.target === "bank_account") return `/financeiro/conciliacao?conta=${item.id}`;
  if (item.target === "receipt") return `/estoque/recebimentos/${item.id}`;
  return null;
};

function Issues({
  title,
  issues,
  onWaive,
}: {
  title: string;
  issues: readonly C.AccountingClosingIssue[];
  onWaive?: (titleId: string, label: string) => void;
}) {
  return (
    <Section title={title}>
      <div className="divide-y">
        {issues.map((issue) => (
          <details key={issue.key} className="group py-3" open={issue.severity === "blocking"}>
            <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-md focus-visible:outline-2 focus-visible:outline-ring">
              <span className="font-medium">{issue.label}</span>
              <SupplyBadge warning={issue.severity === "blocking"}>{issue.count}</SupplyBadge>
              {issue.amount && <span className="text-sm tabular-nums">{formatMoney(issue.amount)}</span>}
            </summary>
            <div className="space-y-3 pt-2 text-sm">
              {HELP[issue.key] && <p className="text-muted-foreground">{HELP[issue.key]}</p>}
              <ul className="space-y-3">
                {issue.items.map((item, i) => {
                  const href = hrefOf(issue.key, item);
                  return (
                    <li key={`${item.id ?? ""}:${i}`} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                        {href ? (
                          <Link className={linkClass} href={href}>
                            {item.label}
                          </Link>
                        ) : (
                          item.label
                        )}
                        {item.on && <span className="text-muted-foreground"> · {formatDate(item.on)}</span>}
                      </span>
                      {item.amount && <span className="tabular-nums">{signedMoney(item.amount)}</span>}
                      {issue.key === "missing_documents" && item.id && onWaive && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-11"
                          aria-label={`Dispensar o documento de ${item.label}`}
                          onClick={() => onWaive(item.id!, item.label)}
                        >
                          Dispensar
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {issue.count > issue.items.length && (
                <p className="text-muted-foreground">
                  Mostrando {issue.items.length} de {issue.count}.
                </p>
              )}
            </div>
          </details>
        ))}
      </div>
    </Section>
  );
}

function Waivers({
  waivers,
  onRevoked,
}: {
  waivers: readonly C.AccountingDocumentWaiver[];
  onRevoked: (next: C.AccountingClosingOverview) => void;
}) {
  const { api, can, timezone } = useAccounting();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<unknown>();
  async function revoke(id: string) {
    if (busy) return;
    setBusy(id);
    setError(undefined);
    try {
      onRevoked(await api.revokeWaiver(id));
    } catch (error) {
      setError(error);
    } finally {
      setBusy("");
    }
  }
  return (
    <Section title="Despesas dispensadas do documento">
      <SupplyError error={error} />
      <ul className="space-y-3 text-sm">
        {waivers.map((w) => (
          <li key={w.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
              <span className="font-medium">{w.label}</span> · {formatMoney(w.amount)}
              <span className="block text-muted-foreground">
                {w.waived.reason} · {w.waived.name}, {dateTime(w.waived.at, timezone)}
              </span>
            </span>
            {can("accounting.manage") && (
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                loading={busy === w.id}
                disabled={!!busy}
                aria-label={`Desfazer a dispensa de ${w.label}`}
                onClick={() => void revoke(w.id)}
              >
                Desfazer
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function History({
  closings,
  onReopen,
}: {
  closings: readonly C.AccountingClosing[];
  onReopen?: (closing: C.AccountingClosing) => void;
}) {
  const { timezone } = useAccounting();
  const labels = new Map(C.ACCOUNTING_CLOSING_ISSUES.map((i) => [i.key, i.label]));
  return (
    <Section title="Meses fechados">
      {!closings.length && <p className="text-sm text-muted-foreground">Nenhum mês fechado ainda.</p>}
      <ul className="divide-y text-sm">
        {closings.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-64 space-y-1">
              <p className="font-medium">
                {monthLabel(c.month)} {c.reopened && <SupplyBadge warning>Reaberto</SupplyBadge>}
              </p>
              <p className="text-muted-foreground">
                {c.entries} {c.entries === 1 ? "lançamento" : "lançamentos"} · {c.closed.name},{" "}
                {dateTime(c.closed.at, timezone)}
              </p>
              {!!c.warnings.length && (
                <p className="text-muted-foreground">
                  Fechado com avisos: {c.warnings.map((w) => `${labels.get(w.key)} (${w.count})`).join(", ")}
                </p>
              )}
              {c.note && <p>{c.note}</p>}
              {c.reopened && (
                <p>
                  Reaberto por {c.reopened.name}, {dateTime(c.reopened.at, timezone)}: {c.reopened.reason}
                </p>
              )}
            </div>
            {c.canReopen && onReopen && (
              <Button variant="outline" aria-label={`Reabrir ${monthLabel(c.month)}`} onClick={() => onReopen(c)}>
                Reabrir
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

const CloseFormSchema = z
  .object({ note: z.string() })
  .transform(contractInput(C.AccountingClosingCreateRequestSchema.pick({ note: true })));
function CloseDialog({
  month,
  warnings,
  onClose,
  onReload,
  onDone,
}: {
  month: string;
  warnings: readonly C.AccountingClosingIssue[];
  onClose: () => void;
  onReload: () => void;
  onDone: (next: C.AccountingClosingOverview) => void;
}) {
  const { api } = useAccounting();
  return (
    <Modal
      title={`Fechar ${monthLabel(month)}`}
      description="Os lançamentos do mês ficam gravados, com número. O que mudar depois entra no próximo mês aberto."
      onClose={onClose}
    >
      {!!warnings.length && (
        <section aria-label="Avisos deste fechamento" className="space-y-2 text-sm">
          <h3 className="font-semibold">O mês fecha com estes avisos</h3>
          <ul className="list-disc space-y-1 pl-5">
            {warnings.map((w) => (
              <li key={w.key}>
                {w.label}: {w.count}
                {w.amount ? ` · ${formatMoney(w.amount)}` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}
      <SupplyForm
        schema={CloseFormSchema}
        defaults={{ note: "" }}
        label="Fechar o mês"
        onSave={async ({ note }) => {
          try {
            // Vai o que está na tela agora: depois de uma recusa, a lista de cima já é a nova.
            onDone(await api.close({ month, acknowledged: warnings.map((w) => w.key), note }));
          } catch (error) {
            // As pendências mudaram enquanto a pessoa conferia: a lista de trás mostra as de agora.
            if (
              error instanceof ProblemError &&
              ["accounting.closing_changed", "accounting.closing_blocked"].includes(error.code)
            )
              onReload();
            throw error;
          }
        }}
      >
        <Field name="note" label="Observação (opcional)" type="textarea" />
      </SupplyForm>
    </Modal>
  );
}
