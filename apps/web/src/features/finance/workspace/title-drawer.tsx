"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { FileUp } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, Stamp, useCommerce, useLoad } from "@/features/sales/shared";
import { useDocumentReadingStatus } from "../document-reader";
import { TitleAttachments } from "../documents/attachments";
import { DocumentTitleDialog } from "../documents/flow";
import { useObligationSection } from "../boletos/obligation";
import { BatchResult, ReverseSettlementDialog, reversalLock } from "../settlements";
import { competenceLabel } from "../title-competence";
import type { FinanceOptions } from "../title-form";
import { DueDateForm, missingDue, PaymentOnlyForm, paymentOnly } from "../title-payment";
import {
  NoteLink,
  PaymentCodeDetail,
  TitleActions,
  TitleObligation,
  TitleTaskDialog,
  titleTaskLabel,
  useTitleTasks,
  type TitleTask,
} from "../titles";
import { withConflict } from "../shared";
import { withholdingText } from "../withholdings";
import { dueLabel, dueText, situation } from "./title-view";
import { Chip, Details, Drawer, Facts, Loading, Money, plural, Problem, shortDate } from "./ui";
import { useFinanceScope } from "./url";
import { unitToday } from "../shared";

const taskText = (task: TitleTask, t: C.FinanceTitle) =>
  task === "settle"
    ? t.direction === "payable"
      ? "Registrar pagamento"
      : "Registrar recebimento"
    : task === "review" || task === "postReview"
      ? "Conferir"
      : titleTaskLabel(task, t);

/** A conta inteira ao lado da lista: o que falta fazer em cima, a origem e o histórico embaixo. */
export function TitleDrawer({
  id,
  direction,
  task: initial,
  options,
  onClose,
  onChange,
}: {
  id: string;
  direction: C.FinanceTitleDirection;
  /** O passo pedido na lista: abre assim que a conta carrega, se a pessoa puder. */
  task: TitleTask | null;
  options?: FinanceOptions;
  onClose: () => void;
  onChange: () => void;
}) {
  const { finance } = useCommerce();
  const state = useLoad(useCallback(() => finance.title(id), [finance, id]));
  const t = state.data;
  return (
    <Drawer
      title={t ? t.counterparty.name : "Conta"}
      description={t ? t.description : "Carregando a conta…"}
      onClose={onClose}
    >
      <Problem state={state} />
      {!t && !state.error && <Loading rows={3} />}
      {t && t.direction !== direction && (
        <p className="text-sm">
          Esta conta é {t.direction === "payable" ? "a pagar" : "a receber"}.{" "}
          <Link
            className="font-medium text-link underline"
            href={`/financeiro/${t.direction === "payable" ? "pagar" : "receber"}?conta=${t.id}`}
          >
            Abrir na lista certa
          </Link>
        </p>
      )}
      {t && t.direction === direction && (
        <TitlePanel
          title={t}
          initial={initial}
          options={options}
          onChange={(message) => {
            state.reload();
            onChange();
            if (message) toast.success(message);
          }}
          onStale={() => {
            state.reload();
            onChange();
            toast.warning("A conta mudou enquanto você olhava. Confira os dados de novo.");
          }}
        />
      )}
    </Drawer>
  );
}

function TitlePanel({
  title: t,
  initial,
  options,
  onChange,
  onStale,
}: {
  title: C.FinanceTitle;
  initial: TitleTask | null;
  options?: FinanceOptions;
  onChange: (message?: string) => void;
  onStale: () => void;
}) {
  const { finance, session, can, canAt, network } = useCommerce();
  const scope = useFinanceScope();
  const tasks = useTitleTasks()(t);
  const [task, setTask] = useState<TitleTask | null>(initial && tasks.includes(initial) ? initial : null);
  const [attaching, setAttaching] = useState(false);
  const [dating, setDating] = useState(false);
  const [batch, setBatch] = useState<C.SettlementBatch | null>(null);
  const [reverse, setReverse] = useState<C.FinanceTitleSettlement | null>(null);
  const reading = useDocumentReadingStatus();
  const linking = useObligationSection(t);
  const payable = t.direction === "payable";
  const today = unitToday(session.units.find((u) => u.id === t.unitId)?.timezone ?? scope.timezone);
  const state = situation(t);
  const due = dueText(t, today);
  const write = canAt(t.unitId, "finance.write");
  const noDate =
    payable && !t.dueOn && write && t.origin !== "acquirer_debit" && !["settled", "cancelled"].includes(t.status);
  const mine = t.approvalRequired && network("finance.approve") && !tasks.includes("approve") && t.status === "open";
  const [main, ...others] = [...tasks].sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b));
  const lines = t.settlements;
  const withheld = C.moneyToCents(t.withholdingAmount) > 0n;
  const saveDue = async (changes: C.FinanceTitleUpdateRequest) => {
    await withConflict(finance.updateTitle(t.id, changes), () => {
      setDating(false);
      onStale();
    });
    setDating(false);
    onChange("Vencimento informado.");
  };
  return (
    <>
      <div className="rounded-xl border bg-muted/40 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div>
            <p className="text-sm text-muted-foreground">
              {["settled", "cancelled"].includes(t.status)
                ? "Valor da conta"
                : payable
                  ? "Saldo a pagar"
                  : "Saldo a receber"}
            </p>
            <p className="text-2xl font-bold tracking-tight">
              <Money value={["settled", "cancelled"].includes(t.status) ? t.amount : t.openAmount} />
            </p>
          </div>
          <div className="space-y-1 text-sm @md:text-right">
            <Chip tone={state.tone}>{state.text}</Chip>
            <p>
              {t.dueOn ? `Vence em ${dueLabel(t)}` : "Sem vencimento"}
              {due && t.dueOn ? <span className="text-muted-foreground"> · {due.text}</span> : null}
            </p>
          </div>
        </div>
        {t.settledAmount !== "0.00" && (
          <p className="mt-1 text-sm text-muted-foreground">
            De <Money value={t.netAmount ?? t.amount} />, já {payable ? "pago" : "recebido"}{" "}
            <Money value={t.settledAmount} />.
          </p>
        )}
      </div>

      {noDate && (
        <div className="space-y-3 rounded-xl border border-warning/50 bg-warning-soft px-4 py-3 text-sm">
          <p>
            <strong className="font-semibold">Falta o vencimento.</strong>{" "}
            {linking
              ? "Vincule os boletos em “Parcelas e boletos”, logo abaixo: as datas vêm deles, nesta mesma conta. Ou digite a data."
              : "Anexe o boleto: a data, o código e o valor vêm preenchidos nesta mesma conta. Ou digite a data."}
          </p>
          <div className="flex flex-wrap gap-2">
            {!linking && (
              <Button disabled={!options} onClick={() => setAttaching(true)}>
                <FileUp aria-hidden="true" />
                Anexar boleto
              </Button>
            )}
            {missingDue(t) && (
              <Button variant="outline" disabled={!options} onClick={() => setDating(true)}>
                Digitar a data
              </Button>
            )}
          </div>
        </div>
      )}
      {mine && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
          Você lançou, conferiu ou mudou o valor desta conta. A aprovação cabe a outra pessoa.
        </p>
      )}
      {t.approvalRequired && !network("finance.approve") && t.status === "open" && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">Espera a aprovação de outra pessoa para ser paga.</p>
      )}
      {t.flags.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-warning-soft px-3 py-2 text-sm">
          {t.flags.map((f) => (
            <li key={f}>{C.FINANCE_TITLE_FLAG_LABELS[f]}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {main && (
          <Button disabled={!options} onClick={() => setTask(main)}>
            {taskText(main, t)}
          </Button>
        )}
        {(write || others.length > 0) && (
          <TitleActions
            title={t}
            detail={t}
            options={options}
            hideSettlementLink
            menuLabel="Mais ações"
            extra={others.map((o) => ({ key: o, label: taskText(o, t), onSelect: () => setTask(o) }))}
            onDone={() => onChange("Conta atualizada.")}
            onConflict={onStale}
          />
        )}
      </div>

      <TitleObligation title={t} options={options} onChange={() => onChange()} />

      <Facts
        items={[
          ["Documento", t.documentNumber ?? "Sem número"],
          ["Unidade", t.unitName],
          ["Categoria", t.category?.name ?? "Não informada"],
          [
            payable ? "Conta prevista para pagar" : "Conta prevista para receber",
            t.expectedAccount?.name ?? "Não definida",
          ],
          withheld && [
            "Retenções na fonte",
            <>
              <Money value={t.withholdingAmount} />
              {t.withholdings && ` · ${withholdingText(t.withholdings.items)}`}
            </>,
          ],
          !!t.netAmount && [
            "Líquido do cartão",
            <>
              <Money value={t.netAmount} /> (taxa de <Money value={t.feeAmount ?? "0.00"} />)
            </>,
          ],
        ]}
      />
      {t.paymentCode && <PaymentCodeDetail code={t.paymentCode} />}
      {t.origin === "refund" && t.paymentKeyMasked && (
        <p className="text-sm">
          Chave PIX da devolução: {t.paymentKeyMasked}. A devolução paga não se estorna: confira o titular antes.
        </p>
      )}

      {payable && (
        <TitleAttachments key={`${t.id}:${t.version}`} title={t} options={options} onChange={() => onChange()} />
      )}

      <Details
        title={payable ? "Pagamentos desta conta" : "Recebimentos desta conta"}
        aside={plural(lines.length, "registro", "registros")}
        open={lines.length > 0}
      >
        {!lines.length && <p className="text-sm text-muted-foreground">Nenhum até agora.</p>}
        <ul className="divide-y">
          {lines.map((l) => {
            const lock = reversalLock(t, l, session);
            return (
              <li key={l.id} className="space-y-1 py-2.5 text-sm first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">
                    {shortDate(l.settledOn)} · {l.linkKind ? C.SETTLEMENT_LINK_KIND_LABELS[l.linkKind] : l.account.name}
                  </span>
                  <Money value={l.principal} className={l.reversed ? "line-through" : "font-semibold"} />
                </div>
                {(
                  [
                    ["Juros", l.interest],
                    ["Multa", l.fine],
                    ["Desconto", l.discount],
                    ["Retido", l.withheld],
                  ] as const
                ).some(([, v]) => v !== "0.00") && (
                  <p className="text-muted-foreground">
                    {(
                      [
                        ["juros", l.interest],
                        ["multa", l.fine],
                        ["desconto", l.discount],
                        ["retido", l.withheld],
                      ] as const
                    )
                      .filter(([, v]) => v !== "0.00")
                      .map(([label, v], i) => (
                        <span key={label}>
                          {i > 0 && " · "}
                          {label} <Money value={v} />
                        </span>
                      ))}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  <Stamp value={l.recorded} unitId={t.unitId} />
                </p>
                {l.reversed ? (
                  <p className="text-xs">
                    Estornada por <Stamp value={l.reversed} unitId={t.unitId} />: {l.reversed.reason}
                  </p>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-4 text-xs">
                    <Link
                      className="inline-flex min-h-6 items-center text-link underline"
                      href={`/financeiro/baixas/${l.batchId}`}
                    >
                      Ver a baixa
                    </Link>
                    {lock ? (
                      <span className="text-muted-foreground">{lock}</span>
                    ) : (
                      <button
                        type="button"
                        className="min-h-6 font-medium text-danger underline"
                        onClick={() => setReverse(l)}
                      >
                        Estornar
                      </button>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Details>

      <Details title="Origem e histórico" aside={C.FINANCE_TITLE_ORIGIN_LABELS[t.origin]}>
        <Facts
          items={[
            ["Valor original", <Money key="v" value={t.amount} />],
            ["Emissão", shortDate(t.issuedOn)],
            ["Competência", competenceLabel(t.competence)],
            t.installments > 1 && ["Parcela", `${t.installment} de ${t.installments}`],
          ]}
        />
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {t.saleNumber && (
            <li>
              {t.saleId && can("sales.read") ? (
                <Link className="inline-flex min-h-8 items-center text-link underline" href={`/vendas/${t.saleId}`}>
                  Abrir a venda nº {t.saleNumber}
                </Link>
              ) : (
                `Venda nº ${t.saleNumber}`
              )}
            </li>
          )}
          {t.recurringPayableId && (
            <li>
              <Link
                className="inline-flex min-h-8 items-center text-link underline"
                href={`/financeiro/despesas-fixas?despesa=${t.recurringPayableId}`}
              >
                Abrir a despesa fixa
              </Link>
            </li>
          )}
          {t.origin === "intercompany" && (
            <li>
              <Link
                className="inline-flex min-h-8 items-center text-link underline"
                href="/financeiro/acerto-entre-cnpjs"
              >
                Abrir o acerto entre CNPJs
              </Link>
            </li>
          )}
          {t.origin === "tax_assessment" && network("fiscal.assessment.read") && (
            <li>
              <Link className="inline-flex min-h-8 items-center text-link underline" href="/fiscal/apuracao">
                Abrir a apuração de CBS e IBS
              </Link>
            </li>
          )}
          {t.note && (
            <li>
              <NoteLink unitId={t.unitId} note={t.note} />
            </li>
          )}
          <li>
            <Link className="inline-flex min-h-8 items-center text-link underline" href={`/financeiro/titulos/${t.id}`}>
              Abrir a página da conta
            </Link>
          </li>
        </ul>
        <ol className="space-y-1.5 text-sm">
          {(
            [
              ["Lançada", t.created],
              ["Conferida", t.reviewed],
              ["Aprovada", t.approved],
              ["Conferida depois de paga", t.postReviewed],
              ["Encargos ou descontos autorizados", t.chargesAuthorization],
              ["Saldo abatido", t.writtenOff],
              ["Cancelada", t.cancelled],
            ] as const
          )
            .filter(([, stamp]) => stamp)
            .map(([label, stamp]) => (
              <li key={label}>
                <span className="font-medium">{label}</span>: <Stamp value={stamp!} unitId={t.unitId} />
                {"amount" in stamp! && (
                  <>
                    {" "}
                    · <Money value={stamp.amount} />
                  </>
                )}
                {"reason" in stamp! && <span className="block text-muted-foreground">{stamp.reason}</span>}
              </li>
            ))}
        </ol>
      </Details>

      {task && (
        <TitleTaskDialog
          title={t}
          task={task}
          heading={task === "settle" ? taskText(task, t) : undefined}
          options={options}
          onClose={() => setTask(null)}
          onDone={() => {
            setTask(null);
            onChange(task === "settle" ? undefined : "Conta atualizada.");
          }}
          onBatch={(b) => {
            setBatch(b);
            toast.success(payable ? "Pagamento registrado." : "Recebimento registrado.");
          }}
          onConflict={() => {
            setTask(null);
            onStale();
          }}
        />
      )}
      {batch && (
        <Modal
          title="Baixa registrada"
          description="Guarde a referência ou abra o extrato da conta."
          onClose={() => setBatch(null)}
        >
          <BatchResult
            batch={batch}
            onChange={(b) => {
              setBatch(b);
              onChange();
            }}
          />
        </Modal>
      )}
      {dating && options && (
        <Modal title="Informar o vencimento" onClose={() => setDating(false)}>
          {paymentOnly(t) ? (
            <PaymentOnlyForm title={t} accounts={options.accounts} onSave={saveDue} />
          ) : (
            <DueDateForm title={t} onSave={saveDue} />
          )}
        </Modal>
      )}
      {attaching && options && (
        <DocumentTitleDialog
          options={options}
          status={reading}
          unitId={t.unitId}
          target={t}
          onClose={() => setAttaching(false)}
          onDone={(message) => {
            setAttaching(false);
            onChange(message);
          }}
        />
      )}
      {reverse && (
        <ReverseSettlementDialog
          line={reverse}
          onClose={() => setReverse(null)}
          onDone={() => {
            setReverse(null);
            onChange("Baixa estornada. A conta voltou a ficar em aberto.");
          }}
        />
      )}
    </>
  );
}
const RANK: readonly TitleTask[] = [
  "review",
  "approve",
  "settle",
  "postReview",
  "key",
  "notReceived",
  "late",
  "charges",
  "writeOff",
];
