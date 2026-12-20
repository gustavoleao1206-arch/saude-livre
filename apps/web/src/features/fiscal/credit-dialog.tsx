"use client";
import Link from "next/link";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/purchases/shared";
import { monthLabel } from "@/features/accounting/shared";
import { brazilianMoneySchema, moneyInput } from "@/features/purchases/money";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { creditMoney, useCreditDecision } from "./credit-shared";
import { Field, Filter, LoadState, Modal, SupplyError, dateTime, formatMoney, useFiscal, useLoad } from "./shared";

const linkClass = "font-medium text-link underline focus-visible:outline-2 focus-visible:outline-ring";
/** LC 214/2025, arts. 47 e 48: o CRM não vê o recolhimento do fornecedor, e quem confirma precisa saber disso. */
const PAYMENT_HINT =
  "O crédito depende do recolhimento da CBS e do IBS pelo fornecedor, que o CRM não acompanha. Confirme com o contador.";

/** ADR-0057 §2.3: a regra do mês é da API; a tela explica o que acontece sem ele. */
const MONTH_HINT =
  "O mês da apuração em que o crédito entra. Em branco, vale o mês da nota; se ele já fechou, o primeiro mês aberto.";

const total = (credits: readonly C.FiscalCredit[], field: "cbs" | "ibs") =>
  C.centsToMoney(credits.reduce((sum, c) => sum + C.moneyToCents(c.highlighted[field] ?? "0.00"), 0n));

/** A decisão mudou por outra pessoa: a tela de trás busca a situação atual. */
const isStale = (error: unknown) =>
  error instanceof ProblemError && ["resource.version_conflict", "fiscal.credit_state"].includes(error.code);

export function ConfirmSelected({
  credits,
  onClose,
  onDecided,
  onStale,
}: {
  credits: readonly C.FiscalCredit[];
  onClose: () => void;
  onDecided: (text: string) => void;
  onStale: () => void;
}) {
  const { api } = useFiscal();
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  async function confirm() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const done = await api.confirmCredits({
        credits: credits.map(({ id, version }) => ({ id, version })),
        month: month || null,
      });
      onClose();
      onDecided(done.count === 1 ? "1 crédito confirmado." : `${done.count} créditos confirmados.`);
    } catch (error) {
      setError(error);
      if (isStale(error)) onStale();
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title={credits.length === 1 ? "Confirmar 1 crédito" : `Confirmar ${credits.length} créditos`}
      description="Cada um entra pelo valor destacado na nota."
      onClose={onClose}
    >
      <dl className="grid grid-cols-2 gap-4 text-sm">
        <Item label="CBS">{formatMoney(total(credits, "cbs"))}</Item>
        <Item label="IBS">{formatMoney(total(credits, "ibs"))}</Item>
      </dl>
      <div className="max-w-xs space-y-2">
        <Filter label="Mês do crédito (opcional)" type="month" value={month} onChange={setMonth} />
        <p className="text-sm text-muted-foreground">{MONTH_HINT}</p>
      </div>
      <p className="text-sm text-muted-foreground">{PAYMENT_HINT}</p>
      <SupplyError error={error} />
      <Button type="button" loading={busy} disabled={busy || !credits.length} onClick={() => void confirm()}>
        Confirmar créditos
      </Button>
    </Modal>
  );
}

export function CreditDialog({
  credit,
  onClose,
  onDecided,
}: {
  credit: C.FiscalCredit;
  onClose: () => void;
  onDecided: (text: string) => void;
}) {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.credit(credit.id), [api, credit.id]));
  const current = state.data ?? credit;
  return (
    <Modal title={current.description} description={C.FISCAL_CREDIT_STATUS_LABELS[current.status]} onClose={onClose}>
      {state.data ? (
        <Detail
          credit={state.data}
          onReload={state.reload}
          onDecided={(text) => {
            onClose();
            onDecided(text);
          }}
        />
      ) : (
        <LoadState state={state} />
      )}
    </Modal>
  );
}

type Action = "confirm" | "refuse" | "reverse";
const ACTION_LABELS: Record<Action, string> = {
  confirm: "Confirmar crédito",
  refuse: "Recusar crédito",
  reverse: "Estornar crédito",
};
/** As decisões que a situação aceita; a API confere de novo. */
function actionsOf(credit: C.FiscalCredit): Action[] {
  if (credit.status === "confirmed") return ["reverse"];
  if (credit.status === "ineligible" || credit.noteCancelled) return [];
  // Sem valor destacado, não há o que confirmar.
  const some = C.moneyToCents(credit.highlighted.cbs ?? "0.00") + C.moneyToCents(credit.highlighted.ibs ?? "0.00") > 0n;
  const confirm: Action[] = some ? ["confirm"] : [];
  return credit.status === "suggested" || credit.status === "review" ? [...confirm, "refuse"] : confirm;
}

function Detail({
  credit,
  onReload,
  onDecided,
}: {
  credit: C.FiscalCreditDetail;
  onReload: () => void;
  onDecided: (text: string) => void;
}) {
  const { timezone, session } = useFiscal();
  const { canDecide } = useCreditDecision();
  const [action, setAction] = useState<Action>();
  const rule = C.FISCAL_CREDIT_RULE_INFO[credit.rule];
  const actions = canDecide(credit.legalEntity.id) ? actionsOf(credit) : [];
  const noteHref =
    credit.note.type === "goods"
      ? `/fiscal/entradas/${credit.note.id}`
      : session.networkPermissions.includes("fiscal.read")
        ? `/fiscal/emitidas-e-recebidas/${credit.note.id}`
        : null;
  const noteText = `Nota ${credit.note.number}${credit.note.itemNumber ? `, item ${credit.note.itemNumber}` : ""}`;
  return (
    <div className="min-w-0 space-y-6 [overflow-wrap:anywhere]">
      {credit.noteCancelled && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          {credit.status === "confirmed"
            ? "A nota foi cancelada ou substituída. Estorne o crédito confirmado."
            : "A nota foi cancelada ou substituída e não dá crédito."}
        </p>
      )}
      <section aria-label="Sugestão" className="space-y-1 rounded-lg bg-muted p-4 text-sm">
        <p className="font-medium">{C.FISCAL_CREDIT_SUGGESTION_LABELS[credit.suggestion]}</p>
        <p>{rule.label}</p>
        <p className="text-muted-foreground">
          {rule.legalBasis} ·{" "}
          {rule.until
            ? `vale de ${formatDate(rule.from)} a ${formatDate(rule.until)}`
            : `vale desde ${formatDate(rule.from)}`}
        </p>
      </section>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <Item label="Nota">
          {noteHref ? (
            <Link className={linkClass} href={noteHref}>
              {noteText}
            </Link>
          ) : (
            noteText
          )}
        </Item>
        <Item label={credit.note.type === "goods" ? "Emissão" : "Competência"}>{formatDate(credit.referenceOn)}</Item>
        <Item label="Fornecedor">
          {credit.issuer.name ?? "Não identificado"}
          {credit.issuer.cnpj && (
            <span className="block text-xs text-muted-foreground">{C.formatCnpj(credit.issuer.cnpj)}</span>
          )}
        </Item>
        <Item label="CNPJ do crédito">
          {credit.legalEntity.name}
          <span className="block text-xs text-muted-foreground">{C.formatCnpj(credit.legalEntity.cnpj)}</span>
        </Item>
        <Item label="CBS destacada">{creditMoney(credit.highlighted.cbs)}</Item>
        <Item label="IBS destacado">{creditMoney(credit.highlighted.ibs)}</Item>
        {credit.status === "confirmed" && (
          <>
            <Item label="CBS confirmada">{formatMoney(credit.balance.cbs)}</Item>
            <Item label="IBS confirmado">{formatMoney(credit.balance.ibs)}</Item>
          </>
        )}
      </dl>
      {!!actions.length && (
        <div className="space-y-4 border-t pt-5">
          <div role="group" aria-label="Decisão" className="flex flex-wrap gap-3">
            {actions.map((a) => (
              <Button
                key={a}
                type="button"
                variant={a === action ? "default" : "outline"}
                aria-pressed={a === action}
                onClick={() => setAction(a === action ? undefined : a)}
              >
                {ACTION_LABELS[a]}
              </Button>
            ))}
          </div>
          {action === "confirm" && <ConfirmForm credit={credit} onReload={onReload} onDecided={onDecided} />}
          {action === "refuse" && <RefuseForm credit={credit} onReload={onReload} onDecided={onDecided} />}
          {action === "reverse" && <ReverseForm credit={credit} onReload={onReload} onDecided={onDecided} />}
        </div>
      )}
      {!!credit.entries.length && (
        <section aria-label="Histórico" className="space-y-3 border-t pt-5">
          <h3 className="font-semibold">Histórico</h3>
          <ol className="space-y-3 text-sm">
            {credit.entries.map((entry) => (
              <li key={entry.id} className="space-y-1">
                <p className="font-medium">
                  {C.FISCAL_CREDIT_ENTRY_KIND_LABELS[entry.kind]}
                  {entry.reason ? `: ${C.FISCAL_CREDIT_REVERSAL_REASON_LABELS[entry.reason].toLowerCase()}` : ""}
                </p>
                {entry.kind !== "refusal" && (
                  <p className="tabular-nums">
                    CBS {formatMoney(entry.amounts.cbs)} · IBS {formatMoney(entry.amounts.ibs)}
                    {entry.month && ` · apuração de ${monthLabel(entry.month)}`}
                  </p>
                )}
                {entry.note && <p>{entry.note}</p>}
                <p className="text-muted-foreground">
                  {entry.recorded.name} · {dateTime(entry.recorded.at, timezone)}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

interface FormProps {
  readonly credit: C.FiscalCreditDetail;
  readonly onReload: () => void;
  readonly onDecided: (text: string) => void;
}
const amounts = { cbs: brazilianMoneySchema(), ibs: brazilianMoneySchema() };
/** Em branco, a API escolhe o mês. */
const optionalMonth = z.string().transform((value) => value || null);
/** A observação só é exigida em alguns casos: quem sabe é a API, e o campo vazio vai como nulo. */
const optionalNote = z.string().transform((value) => value.trim() || null);

function ConfirmForm({ credit, onReload, onDecided }: FormProps) {
  const { api } = useFiscal();
  const noteRequired = credit.status === "refused" || credit.status === "reversed";
  return (
    <SupplyForm
      schema={z.object({ ...amounts, month: optionalMonth, note: optionalNote })}
      defaults={{
        cbs: moneyInput(credit.highlighted.cbs ?? "0.00"),
        ibs: moneyInput(credit.highlighted.ibs ?? "0.00"),
        month: "",
        note: "",
      }}
      label="Confirmar crédito"
      savedMessage=""
      onReload={onReload}
      onSave={async (value) => {
        await api.confirmCredit(credit.id, { ...value, version: credit.version });
        onDecided("Crédito confirmado.");
      }}
    >
      <Amounts />
      <Field name="month" type="month" label="Mês do crédito (opcional)" help={MONTH_HINT} />
      <Field
        name="note"
        type="textarea"
        label={noteRequired ? "Motivo" : "Observação"}
        help={
          noteRequired
            ? "Explique por que o crédito volta a valer."
            : "Obrigatória quando o valor é diferente do destacado na nota."
        }
      />
      <p className="text-sm text-muted-foreground">{PAYMENT_HINT}</p>
    </SupplyForm>
  );
}

function RefuseForm({ credit, onReload, onDecided }: FormProps) {
  const { api } = useFiscal();
  return (
    <SupplyForm
      schema={C.FiscalCreditRefuseRequestSchema.omit({ version: true })}
      defaults={{ note: "" }}
      label="Recusar crédito"
      savedMessage=""
      onReload={onReload}
      onSave={async (value) => {
        await api.refuseCredit(credit.id, { ...value, version: credit.version });
        onDecided("Crédito recusado.");
      }}
    >
      <Field name="note" type="textarea" label="Motivo" required />
    </SupplyForm>
  );
}

function ReverseForm({ credit, onReload, onDecided }: FormProps) {
  const { api } = useFiscal();
  return (
    <SupplyForm
      schema={z.object({
        ...amounts,
        reason: C.FiscalCreditReversalReasonSchema,
        month: optionalMonth,
        note: C.FiscalCreditRefuseRequestSchema.shape.note,
      })}
      defaults={{
        cbs: moneyInput(credit.balance.cbs),
        ibs: moneyInput(credit.balance.ibs),
        reason: credit.noteCancelled ? "cancelled" : "",
        month: "",
        note: "",
      }}
      label="Estornar crédito"
      savedMessage=""
      onReload={onReload}
      onSave={async (value) => {
        await api.reverseCredit(credit.id, { ...value, version: credit.version });
        onDecided("Crédito estornado.");
      }}
    >
      <Field name="reason" label="Motivo" options={C.FISCAL_CREDIT_REVERSAL_REASON_LABELS} required />
      <Amounts />
      <Field
        name="month"
        type="month"
        label="Mês do estorno (opcional)"
        help="Em branco, o estorno entra no mês atual; na correção, no mês em que o crédito entrou."
      />
      <Field name="note" type="textarea" label="O que aconteceu" required />
    </SupplyForm>
  );
}

const Amounts = () => (
  <div className="grid gap-4 sm:grid-cols-2">
    <Field name="cbs" type="money" label="CBS" required />
    <Field name="ibs" type="money" label="IBS" required />
  </div>
);

export function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}
