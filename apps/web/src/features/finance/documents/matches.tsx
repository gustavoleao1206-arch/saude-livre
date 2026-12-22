"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { z } from "zod";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { brazilianMoneySchema, dateLabel, Field, formatMoney, moneyInput } from "@/features/sales/shared";
import { parcelsTotal } from "./parcels";

/** Os títulos do documento: as parcelas dele ou, sem parcelas, o próprio vencimento, valor e código. */
export const documentParcels = (draft: C.FinanceTitleDocumentDraft): C.FinanceDocumentParcel[] =>
  draft.parcels.length
    ? draft.parcels
    : draft.dueOn || draft.amount || draft.paymentCode
      ? [{ dueOn: draft.dueOn, amount: draft.amount, paymentCode: draft.paymentCode }]
      : [];

export function matchRequest(
  draft: C.FinanceTitleDocumentDraft,
  unitId: string,
  sha256: string | null,
): C.FinanceDocumentMatchRequest {
  const cnpj = draft.supplier?.cnpj ?? null;
  return {
    unitId,
    supplierId: draft.supplier?.supplierId ?? null,
    cnpj: cnpj && C.isValidCnpj(cnpj) ? cnpj : null,
    documentNumber: draft.documentNumber,
    amount: draft.amount,
    documentTotal: draft.documentTotal,
    parcels: documentParcels(draft),
    sha256,
  };
}

const HEADINGS: Record<C.FinanceDocumentMatchLevel, [title: string, text: string]> = {
  duplicate: ["Este documento já está no sistema", "Abra a conta antes de lançar de novo."],
  exact: [
    "Encontramos a conta deste documento",
    "Ela já foi lançada. Vincule o documento para completar o que falta, sem lançar outra.",
  ],
  possible: ["Esta conta pode já existir", "Fornecedor e valor iguais não bastam: confira antes de vincular."],
};

/** Cada parcela do documento combina com uma conta diferente que já existe: vincula todas de uma vez. */
export function wholeSet(matches: readonly C.FinanceDocumentMatch[], parcels: readonly C.FinanceDocumentParcel[]) {
  if (parcels.length < 2) return null;
  const rows = parcels.map((_, i) =>
    matches.find(
      (m) => m.parcel === i && m.action === "link" && m.level === "exact" && m.reasons.includes("same_amount"),
    ),
  );
  return rows.every((m) => m !== undefined) && new Set(rows.map((m) => m.title.id)).size === rows.length ? rows : null;
}

export function DocumentMatches({
  matches,
  draft,
  onLink,
  onAttachOnly,
  onNew,
}: {
  matches: readonly C.FinanceDocumentMatch[];
  draft: C.FinanceTitleDocumentDraft;
  onLink: (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => Promise<void>;
  onAttachOnly: (titleId: string) => Promise<void>;
  onNew: () => void;
}) {
  const parcels = documentParcels(draft);
  const set = wholeSet(matches, parcels);
  const best = matches[0]!;
  const [open, setOpen] = useState<string | null>(!set && best.level !== "possible" ? best.title.id : null);
  const [title, text] = HEADINGS[best.level];
  const taken = matches.some((m) => m.reasons.includes("same_payment_code"));
  return (
    <section aria-labelledby="contas-do-documento" className="min-w-0 space-y-4">
      <div className="space-y-1">
        <h3 id="contas-do-documento" className="text-base font-semibold">
          {title}
        </h3>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {set && (
        <SupplyForm
          schema={z.unknown()}
          defaults={{}}
          label={`Vincular as ${String(set.length)} parcelas`}
          savedMessage=""
          onSave={() =>
            onLink(
              set.map((m, i) => ({
                titleId: m.title.id,
                version: m.title.version,
                parcels: [{ ...parcels[i]!, amount: m.title.amount }],
              })),
            )
          }
        >
          <ul className="space-y-2 text-sm">
            {set.map((m, i) => (
              <li key={m.title.id} className="rounded-lg border p-3">
                <strong>{m.title.description}</strong> · {formatMoney(m.title.amount)}
                <br />
                Vencimento: {m.title.dueOn ? dateLabel(m.title.dueOn) : "sem vencimento"} →{" "}
                {parcels[i]!.dueOn ? dateLabel(parcels[i]!.dueOn) : "não informado"}
              </li>
            ))}
          </ul>
        </SupplyForm>
      )}
      <ul className="space-y-3">
        {matches.map((match) => (
          <li key={match.title.id}>
            <MatchCard
              match={match}
              draft={draft}
              open={open === match.title.id}
              onToggle={() => setOpen((id) => (id === match.title.id ? null : match.title.id))}
              onLink={onLink}
              onAttachOnly={onAttachOnly}
            />
          </li>
        ))}
      </ul>
      {!taken && (
        <Button type="button" variant="outline" onClick={onNew}>
          {matches.length > 1 ? "Não é nenhuma destas: lançar conta nova" : "Não é esta: lançar conta nova"}
        </Button>
      )}
    </section>
  );
}

function MatchCard({
  match: { title: t, reasons, action, level, replacesPaymentCode, parcel },
  draft,
  open,
  onToggle,
  onLink,
  onAttachOnly,
}: {
  match: C.FinanceDocumentMatch;
  draft: C.FinanceTitleDocumentDraft;
  open: boolean;
  onToggle: () => void;
  onLink: (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => Promise<void>;
  onAttachOnly: (titleId: string) => Promise<void>;
}) {
  const id = useId();
  const stored = reasons.includes("same_file");
  return (
    <article aria-label={t.description} className="min-w-0 space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <Link href={`/financeiro/titulos/${t.id}`} target="_blank" className="font-semibold underline">
            {t.description}
          </Link>
          <p className="text-sm text-muted-foreground">
            {t.counterparty.name} · {t.unitName} · {C.FINANCE_TITLE_ORIGIN_LABELS[t.origin]}
          </p>
        </div>
        <p className="text-right text-sm">
          <strong className="block text-base tabular-nums">{formatMoney(t.openAmount)}</strong>
          <span className="text-muted-foreground">saldo em aberto</span>
        </p>
      </div>
      <p className="text-sm">
        {t.dueOn ? `Vence em ${dateLabel(t.dueOn)}` : "Sem vencimento"} · {C.FINANCE_TITLE_STATUS_LABELS[t.status]}
        {t.documentNumber && ` · Documento ${t.documentNumber}`}
      </p>
      <ul aria-label="Por que esta conta apareceu" className="flex flex-wrap gap-1.5">
        {reasons.map((r) => (
          <li key={r} className="rounded-full bg-muted px-2.5 py-1 text-xs">
            {C.FINANCE_DOCUMENT_MATCH_REASON_LABELS[r]}
          </li>
        ))}
      </ul>
      {action === "none" || level === "duplicate" ? (
        stored ? (
          <p className="text-sm">O arquivo já está guardado nesta conta.</p>
        ) : (
          <AttachOnly onAttach={() => onAttachOnly(t.id)} />
        )
      ) : (
        <>
          <Button
            type="button"
            variant={open ? "ghost" : "outline"}
            aria-expanded={open}
            aria-controls={id}
            onClick={onToggle}
          >
            {open ? "Fechar" : action === "split" ? "Ver a divisão em parcelas" : "Ver o que será preenchido"}
          </Button>
          <div id={id} hidden={!open}>
            {open && (
              <LinkDocument
                title={t}
                draft={draft}
                split={action === "split"}
                parcel={parcel}
                replacesPaymentCode={replacesPaymentCode}
                onLink={onLink}
              />
            )}
          </div>
        </>
      )}
    </article>
  );
}

function AttachOnly({ onAttach }: { onAttach: () => Promise<void> }) {
  return (
    <SupplyForm
      schema={z.unknown()}
      defaults={{}}
      label="Guardar o arquivo nesta conta"
      savedMessage=""
      onSave={onAttach}
    >
      {null}
    </SupplyForm>
  );
}

const lineSchema = z.object({
  dueOn: z
    .string()
    .transform((v) => v || null)
    .pipe(C.IsoDateSchema.nullable()),
  amount: brazilianMoneySchema(),
  paymentCode: z.string().nullable(),
});

/** Um aviso que serve para a lista e para o detalhe: a conta da lista não traz o código que já tem. */
type LinkTitle = Pick<
  C.FinanceTitleListItem,
  "id" | "version" | "amount" | "dueOn" | "documentNumber" | "unitName" | "description" | "installment" | "installments"
> & { readonly paymentCode?: string | null };

/** A parcela do documento que é desta conta, quando só uma pode ser; nula quando a pessoa precisa dizer. */
export function parcelOf(title: LinkTitle, parcels: readonly C.FinanceDocumentParcel[]): number | null {
  const only = (test: (p: C.FinanceDocumentParcel, i: number) => boolean) => {
    const found = parcels.flatMap((p, i) => (test(p, i) ? [i] : []));
    return found.length === 1 ? found[0]! : null;
  };
  const sameAmount = (p: C.FinanceDocumentParcel) =>
    p.amount !== null && C.moneyToCents(p.amount) === C.moneyToCents(title.amount);
  return (
    only((p) => !!title.paymentCode && p.paymentCode === title.paymentCode) ??
    only((p) => sameAmount(p) && title.dueOn !== null && p.dueOn === title.dueOn) ??
    only(sameAmount) ??
    only((p, i) => sameAmount(p) && title.installments === parcels.length && title.installment === i + 1)
  );
}

/** O documento com várias parcelas numa conta só: a pessoa confere qual delas é a desta conta. */
export function LinkDocument({
  title,
  draft,
  split,
  parcel = null,
  replacesPaymentCode = false,
  onLink,
}: {
  title: LinkTitle;
  draft: C.FinanceTitleDocumentDraft;
  split: boolean;
  /** A parcela que a busca já ligou a esta conta. */
  parcel?: number | null;
  replacesPaymentCode?: boolean;
  onLink: (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => Promise<void>;
}) {
  const id = useId();
  const parcels = documentParcels(draft);
  const choose = !split && parcel === null && parcels.length > 1;
  const [picked, setPicked] = useState<number | null>(() => (choose ? parcelOf(title, parcels) : parcel));
  const code = parcels[picked ?? 0]?.paymentCode ?? null;
  const replaces =
    title.paymentCode === undefined
      ? replacesPaymentCode
      : title.paymentCode !== null && (split || (code !== null && code !== title.paymentCode));
  return (
    <div className="space-y-4">
      {choose && (
        <fieldset className="min-w-0 space-y-2">
          <legend className="text-sm font-medium">Qual parcela do documento é a desta conta?</legend>
          {parcels.map((p, i) => (
            <label key={i} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm">
              <input
                type="radio"
                name={id}
                className="size-4 shrink-0"
                checked={picked === i}
                onChange={() => setPicked(i)}
              />
              <span>
                Parcela {i + 1} · {p.dueOn ? `vence em ${dateLabel(p.dueOn)}` : "sem vencimento"} ·{" "}
                {p.amount ? formatMoney(p.amount) : "sem valor"}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {(!choose || picked !== null) && (
        <LinkForm
          key={picked ?? "todas"}
          title={title}
          draft={draft}
          split={split}
          parcel={picked}
          replacesPaymentCode={replaces}
          onLink={onLink}
        />
      )}
    </div>
  );
}

/**
 * O que muda na conta que já existe. O valor total não muda: com uma parcela, completa o vencimento e o código; com mais,
 * divide a conta, e o que falta do valor fica numa parcela sem vencimento, à espera do outro boleto.
 */
function LinkForm({
  title: t,
  draft,
  split,
  parcel,
  replacesPaymentCode,
  onLink,
}: {
  title: LinkTitle;
  draft: C.FinanceTitleDocumentDraft;
  split: boolean;
  parcel: number | null;
  replacesPaymentCode: boolean;
  onLink: (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => Promise<void>;
}) {
  const all = documentParcels(draft);
  const total = C.moneyToCents(t.amount);
  const sum = all.reduce((s, p) => s + (p.amount ? C.moneyToCents(p.amount) : 0n), 0n);
  const one = all[parcel ?? 0] ?? { dueOn: null, amount: null, paymentCode: null };
  const lines = split
    ? [
        ...all.map((p) => ({
          dueOn: p.dueOn ?? "",
          amount: moneyInput(p.amount ?? "0.00"),
          paymentCode: p.paymentCode,
        })),
        ...(sum < total ? [{ dueOn: "", amount: moneyInput(C.centsToMoney(total - sum)), paymentCode: null }] : []),
      ]
    : [{ dueOn: one.dueOn ?? t.dueOn ?? "", amount: moneyInput(t.amount), paymentCode: one.paymentCode }];
  const otherAmount = !split && one.amount !== null && C.moneyToCents(one.amount) !== total;
  const schema = z.object({ parcels: z.array(lineSchema), different: z.boolean().optional() }).superRefine((v, ctx) => {
    if (!split && !v.parcels[0]?.dueOn)
      ctx.addIssue({ code: "custom", path: ["parcels.0.dueOn"], message: "Informe o vencimento" });
    if (split && v.parcels.reduce((s, p) => s + C.moneyToCents(p.amount), 0n) !== total)
      ctx.addIssue({
        code: "custom",
        path: ["root"],
        message: `A soma precisa ser ${formatMoney(t.amount)}, o valor da conta.`,
      });
    if (otherAmount && !v.different)
      ctx.addIssue({ code: "custom", path: ["different"], message: "Confirme que é a mesma conta" });
  });
  return (
    <SupplyForm
      schema={schema}
      defaults={{ parcels: lines, different: false }}
      label={split ? `Dividir em ${String(lines.length)} parcelas` : "Vincular ao título existente"}
      savedMessage=""
      onSave={(v) => onLink([{ titleId: t.id, version: t.version, parcels: v.parcels }])}
    >
      <div className="space-y-4 border-t pt-4">
        <p className="text-sm font-medium">
          {split ? "A conta vira estas parcelas, da mesma origem:" : "O que será preenchido nesta conta:"}
        </p>
        {lines.map((line, i) => (
          <div
            key={i}
            role="group"
            aria-label={split ? `Parcela ${String(i + 1)}` : "Vencimento"}
            className="grid gap-3 sm:grid-cols-2"
          >
            <Field
              name={`parcels.${String(i)}.dueOn`}
              label={split ? `Vencimento da parcela ${String(i + 1)}` : "Vencimento"}
              type="date"
              help={
                split
                  ? line.dueOn
                    ? undefined
                    : "Em branco: espera o outro boleto."
                  : t.dueOn
                    ? `Hoje: ${dateLabel(t.dueOn)}.`
                    : "Hoje: sem vencimento."
              }
            />
            {split && (
              <Field name={`parcels.${String(i)}.amount`} label={`Valor da parcela ${String(i + 1)}`} type="money" />
            )}
            {line.paymentCode && (
              <p className="min-w-0 break-all font-mono text-xs text-muted-foreground sm:col-span-2">
                Código: {C.formatDigitableLine(line.paymentCode)}
              </p>
            )}
          </div>
        ))}
        {split && <SplitTotal total={total} />}
        {!t.documentNumber && draft.documentNumber && <p className="text-sm">Documento: {draft.documentNumber}</p>}
        {replacesPaymentCode && (
          <p className="rounded-lg bg-warning-soft p-3 text-sm">
            {split
              ? "Esta conta já tem um código de pagamento, do valor inteiro: ele sai, e cada parcela fica com o do boleto dela."
              : "Esta conta já tem um código de pagamento, que será trocado pelo do documento."}
          </p>
        )}
        {otherAmount && <DifferentAmount document={one.amount!} title={t.amount} />}
        <p className="text-sm text-muted-foreground">
          O valor total da conta continua {formatMoney(t.amount)}, e o arquivo fica guardado nela.
        </p>
      </div>
    </SupplyForm>
  );
}

function SplitTotal({ total }: { total: bigint }) {
  const { control } = useFormContext();
  const values = useWatch({ control, name: "parcels" }) as { amount?: unknown }[];
  const sum = parcelsTotal(values);
  return (
    <p role="status" className={`text-sm font-medium ${sum === total ? "" : "text-danger"}`}>
      Soma: {sum === null ? "—" : formatMoney(C.centsToMoney(sum))} de {formatMoney(C.centsToMoney(total))}
    </p>
  );
}

function DifferentAmount({ document, title }: { document: string; title: string }) {
  const { register, formState } = useFormContext();
  const id = useId();
  const error = formState.errors.different?.message;
  return (
    <div className="space-y-2 rounded-lg bg-warning-soft p-3 text-sm">
      <p>
        O boleto é de <strong>{formatMoney(document)}</strong> e a conta, de <strong>{formatMoney(title)}</strong>. O
        valor da conta não muda aqui: juros, desconto ou retenção entram na baixa.
      </p>
      <label htmlFor={id} className="flex min-h-11 items-center gap-2">
        <input id={id} type="checkbox" className="size-4" {...register("different")} />É a mesma conta
      </label>
      {error && (
        <p role="alert" className="text-danger">
          {String(error)}
        </p>
      )}
    </div>
  );
}
