"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { formatMoney } from "@/features/purchases/money";
import { dateTime, Field, ListState, Modal, SupplyBadge, useCursor } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { Result, Section } from "@/features/stock/shared";
import { formatDate } from "@/lib/format";
import {
  AccountingPage,
  initialFilters,
  linkClass,
  monthsOf,
  MonthSelect,
  type Scope,
  scopeQuery,
  ScopeSelect,
  Select,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

export function LossesPage() {
  return (
    <AccountingPage
      title="Perdas de vacina"
      description="A conferência dos documentos que tornam a perda dedutível"
      permission="accounting.read"
    >
      <WithContext>{(context) => <Filters context={context} />}</WithContext>
    </AccountingPage>
  );
}

function Filters({ context }: { context: C.AccountingContext }) {
  const [scope, setScope] = useState<Scope>(initialFilters(context).scope);
  const [month, setMonth] = useState("");
  const [pending, setPending] = useState("true");
  return (
    <>
      <div className="surface space-y-2 p-4 text-sm sm:p-6">
        <p>
          A perda de vacina nasce <strong>indedutível</strong>. Ela passa a dedutível quando o descarte tem o laudo da
          autoridade sanitária e a prova da inutilização, e o Contábil confere os dois.
        </p>
        <p className="text-muted-foreground">
          Base legal: RIR/2018, art. 303, II, “a”, e Solução de Consulta SRRF06 nº 6.015/2019. A mudança entra na DRE no
          mês da conferência.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ScopeSelect context={context} value={scope} onChange={setScope} />
        <MonthSelect
          label="Mês da perda"
          value={month}
          months={monthsOf(context)}
          onChange={setMonth}
          emptyLabel="Todos"
        />
        <Select label="Situação" value={pending} onChange={setPending}>
          <option value="true">A resolver</option>
          <option value="false">Todas</option>
        </Select>
      </div>
      <Losses key={`${scope}:${month}:${pending}`} scope={scope} month={month} pending={pending as "true" | "false"} />
    </>
  );
}

const ATTENTION: C.AccountingLossSituation[] = ["no_disposal", "missing_documents", "to_review"];

function Losses({ scope, month, pending }: { scope: Scope; month: string; pending: "true" | "false" }) {
  const { api, can } = useAccounting();
  // Os totais vêm com a primeira página: são do período inteiro, e não só do que foi carregado.
  const [summary, setSummary] = useState<C.AccountingLossPage["summary"]>();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await api.losses({
          ...scopeQuery(scope),
          month: month || undefined,
          pending,
          cursor,
          limit: 30,
        });
        if (!cursor) setSummary(page.summary);
        return { ...page, items: page.items.map((row) => ({ ...row, id: row.movementId })) };
      },
      [api, scope, month, pending],
    ),
  );
  const [review, setReview] = useState<C.AccountingLoss>();
  const [notice, setNotice] = useState({ text: "", key: 0 });
  return (
    <>
      {summary && (
        <dl className="surface grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
          <div>
            <dt className="text-sm text-muted-foreground">Dedutíveis, com laudo conferido</dt>
            <dd className="text-xl font-semibold tabular-nums">{formatMoney(summary.deductible)}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Indedutíveis até agora</dt>
            <dd className="text-xl font-semibold tabular-nums">{formatMoney(summary.nondeductible)}</dd>
          </div>
        </dl>
      )}
      <Result focusKey={notice.key || undefined}>{notice.text}</Result>
      <Section title={pending === "true" ? "Perdas a resolver" : "Perdas"}>
        {!!list.items.length && (
          <ResponsiveFinanceTable
            caption="Perdas de vacina e a situação dos documentos"
            labels={["Data e unidade", "Vacina", "Custo", "Situação", "Descarte"]}
          >
            {list.items.map((loss) => (
              <tr key={loss.movementId}>
                <td>
                  <span className="font-medium">{formatDate(loss.occurredOn)}</span>
                  <span className="block text-muted-foreground">{loss.unit.name}</span>
                </td>
                <td>
                  {loss.vaccineName}
                  <span className="block text-muted-foreground">
                    Lote {loss.lotNumber} · {loss.doses} {loss.doses === 1 ? "dose" : "doses"} ·{" "}
                    {C.STOCK_LOSS_REASON_LABELS[loss.reason]}
                  </span>
                </td>
                <td className="tabular-nums">{formatMoney(loss.amount)}</td>
                <td>
                  <SupplyBadge warning={ATTENTION.includes(loss.situation)}>
                    {C.ACCOUNTING_LOSS_SITUATION_LABELS[loss.situation]}
                  </SupplyBadge>
                  <Missing loss={loss} />
                </td>
                <td>
                  <div className="space-y-2">
                    {loss.disposal ? (
                      <span className="block">
                        {formatDate(loss.disposal.disposedOn)} ·{" "}
                        {C.STOCK_DISPOSAL_DESTINATION_LABELS[loss.disposal.destination]}
                      </span>
                    ) : (
                      "—"
                    )}
                    {loss.disposal && (loss.situation === "to_review" || loss.disposal.review) && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        aria-label={`${actionOf(loss, can("accounting.manage"))} do lote ${loss.lotNumber}`}
                        onClick={() => setReview(loss)}
                      >
                        {actionOf(loss, can("accounting.manage"))}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </ResponsiveFinanceTable>
        )}
        <ListState
          list={list}
          empty={
            pending === "true"
              ? { title: "Nenhuma perda a resolver", description: "Todas as perdas do período já têm uma decisão." }
              : { title: "Nenhuma perda", description: "Nenhuma perda de vacina no período." }
          }
        />
      </Section>
      {review?.disposal && (
        <Review
          disposal={review.disposal}
          onClose={() => setReview(undefined)}
          onDone={(decision) => {
            setReview(undefined);
            setNotice({
              text: decision === "deductible" ? "Perda marcada como dedutível." : "Perda mantida como indedutível.",
              key: Date.now(),
            });
            list.reload();
          }}
        />
      )}
    </>
  );
}

const actionOf = (loss: C.AccountingLoss, manage: boolean) =>
  manage && loss.situation === "to_review" ? "Conferir" : "Ver conferência";

/** O que falta, e onde resolver: o descarte e os arquivos ficam no Estoque. */
function Missing({ loss }: { loss: C.AccountingLoss }) {
  if (loss.situation === "no_disposal")
    return (
      <p className="mt-2 text-sm">
        Registre em{" "}
        <Link className={linkClass} href="/estoque/descartes">
          Descartes
        </Link>
        .
      </p>
    );
  if (loss.situation !== "missing_documents" || !loss.disposal) return null;
  const has = new Set(loss.disposal.attachments.map((a) => a.document));
  const missing = (["sanitary_report", "destruction_proof"] as const).filter((d) => !has.has(d));
  return (
    <p className="mt-2 text-sm">
      Falta: {missing.map((d) => C.STOCK_ATTACHMENT_DOCUMENT_LABELS[d].toLowerCase()).join(" e ")}. Envie em{" "}
      <Link className={linkClass} href="/estoque/descartes">
        Descartes
      </Link>
      .
    </p>
  );
}

type Disposal = NonNullable<C.AccountingLoss["disposal"]>;
const DECISIONS = {
  deductible: "Dedutível: o laudo e a prova conferem",
  nondeductible: "Indedutível: manter fora da dedução",
};
const ReviewFormSchema = z
  .object({
    decision: z.string(),
    reportNumber: z.string(),
    reportOn: z.string(),
    authority: z.string(),
    note: z.string(),
  })
  .transform((v) => ({ ...v, decision: v.decision || undefined, reportOn: v.reportOn || null }))
  .transform(contractInput(C.AccountingLossReviewRequestSchema));

function Review({
  disposal,
  onClose,
  onDone,
}: {
  disposal: Disposal;
  onClose: () => void;
  onDone: (decision: C.AccountingLossReview["decision"]) => void;
}) {
  const { api, can, timezone } = useAccounting();
  const { review } = disposal;
  return (
    <Modal
      title={`Descarte de ${formatDate(disposal.disposedOn)}`}
      description={`A decisão vale para ${disposal.doses === 1 ? "a dose" : `as ${disposal.doses} doses`} deste descarte.`}
      onClose={onClose}
    >
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <Item label="Destino">{C.STOCK_DISPOSAL_DESTINATION_LABELS[disposal.destination]}</Item>
        <Item label="Empresa e manifesto">
          {[disposal.companyName, disposal.manifestNumber].filter(Boolean).join(" · ") || "Não informados"}
        </Item>
      </dl>
      <section aria-label="Documentos do descarte" className="space-y-2 text-sm">
        <h3 className="font-semibold">Documentos do descarte</h3>
        {disposal.attachments.length ? (
          <ul className="list-disc space-y-1 pl-5">
            {disposal.attachments.map((a) => (
              <li key={a.id} className="[overflow-wrap:anywhere]">
                {a.document ? C.STOCK_ATTACHMENT_DOCUMENT_LABELS[a.document] : "Outro arquivo"}: {a.fileName}
              </li>
            ))}
          </ul>
        ) : (
          <p>Nenhum arquivo enviado.</p>
        )}
        <p>
          Abra os arquivos em{" "}
          <Link className={linkClass} href="/estoque/descartes">
            Descartes
          </Link>{" "}
          antes de decidir.
        </p>
      </section>
      {review && (
        <section aria-label="Conferência em vigor" className="space-y-1 rounded-lg border p-4 text-sm">
          <h3 className="font-semibold">
            {review.decision === "deductible" ? "Conferida como dedutível" : "Mantida como indedutível"}
          </h3>
          <p>
            {review.reviewed.name} · {dateTime(review.reviewed.at, timezone)}
          </p>
          {review.reportNumber && (
            <p>
              Laudo nº {review.reportNumber}, de {review.reportOn ? formatDate(review.reportOn) : "—"}, emitido por{" "}
              {review.authority}
            </p>
          )}
          {review.note && <p>{review.note}</p>}
        </section>
      )}
      {can("accounting.manage") && (
        <SupplyForm
          schema={ReviewFormSchema}
          defaults={{ decision: "", reportNumber: "", reportOn: "", authority: "", note: "" }}
          label={review ? "Mudar a decisão" : "Gravar a decisão"}
          onSave={async (input) => {
            await api.reviewDisposal(disposal.id, input);
            onDone(input.decision);
          }}
        >
          <Field name="decision" label="Decisão" options={DECISIONS} required />
          <Field name="reportNumber" label="Número do laudo" help="Obrigatório para a decisão dedutível." />
          <Field name="reportOn" label="Data do laudo" type="date" />
          <Field name="authority" label="Quem emitiu o laudo" help="Por exemplo: Vigilância Sanitária de Maceió." />
          <Field name="note" label="Observação" type="textarea" help="Obrigatória para manter indedutível." />
        </SupplyForm>
      )}
    </Modal>
  );
}
function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}
