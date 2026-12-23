"use client";
import { FileSearchIcon, PencilLineIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { Chip, Money, shortDate } from "../workspace/ui";
import { DateField, MoneyField, TextField } from "./fields";
import { codeEnd, inline, rowStatus } from "./text";

const TWO_READINGS: readonly C.BoletoIssueCode[] = ["due_conflict", "due_ambiguous"];

/** Uma pendência: o que é, o que foi lido e como resolver ali mesmo. */
export function IssueLine({
  issue,
  confirmLabel = "Conferi e está certo",
  onConfirm,
  children,
}: {
  issue: C.BoletoIssue;
  confirmLabel?: string;
  onConfirm?: (done: boolean) => void;
  children?: ReactNode;
}) {
  const info = issue.level === "info";
  // A marca aparece no clique; a resposta da API traz a pendência nova e passa a valer.
  const [mine, setMine] = useState<{ issue: C.BoletoIssue; done: boolean }>();
  return (
    <li className={cn("rounded-lg px-3 py-2 text-sm", info ? "bg-muted" : "bg-warning-soft")}>
      <p className="flex gap-2">
        {!info && <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />}
        <span className="min-w-0 break-words">
          {C.BOLETO_ISSUE_LABELS[issue.code]}.
          {issue.detail && <span className="block text-muted-foreground">{issue.detail}</span>}
        </span>
      </p>
      {children}
      {issue.level === "confirm" && onConfirm && (
        <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2 font-medium">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={mine?.issue === issue ? mine.done : issue.acknowledged}
            onChange={(e) => {
              setMine({ issue, done: e.target.checked });
              onConfirm(e.target.checked);
            }}
          />
          {confirmLabel}
        </label>
      )}
    </li>
  );
}

export function BoletoRowItem({
  row,
  values,
  number,
  total,
  assigned,
  pageOf,
  selected,
  editing,
  stale,
  onPatch,
  onView,
  onEdit,
  onRemove,
}: {
  /** O que a API calculou; nulo enquanto a linha nova ainda não foi. */
  row: C.BoletoDraftRow | undefined;
  values: C.BoletoDraftRowValues;
  number: number;
  total: number;
  assigned: boolean;
  /** O nome do arquivo, quando há mais de um. */
  pageOf: string | null;
  selected: boolean;
  editing: boolean;
  stale: boolean;
  onPatch: (patch: Partial<C.BoletoDraftRowValues>, now?: boolean) => void;
  onView?: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const heading = useId();
  const status = row ? rowStatus(row, assigned) : { text: "Conferindo…", tone: "neutral" as const };
  const settled = row?.state === "linked" || row?.state === "excluded";
  // O campo que a pessoa começou a preencher não some quando o valor chega a valer: ela pode ainda estar digitando.
  const [touched, setTouched] = useState({ due: false, amount: false });
  const missingDue = !settled && !!row && ((!values.dueOn && row.effectiveDueOn === null) || touched.due);
  const missingAmount = !settled && !!row && !row.codeAmount && (row.effectiveAmount === null || touched.amount);
  const adjusted = [values.interest, values.fine, values.discount, values.withheld].some((v) => C.moneyToCents(v) > 0n);
  const [adjusting, setAdjusting] = useState(adjusted);
  const open = editing && !settled;
  const issues = row?.issues ?? [];
  const pages = row?.pages.length ? row.pages : values.page ? [values.page] : [];
  const end = codeEnd(row?.digitableLine ?? null);
  const acknowledge = (code: C.BoletoIssueCode, done: boolean) =>
    onPatch(
      TWO_READINGS.includes(code)
        ? { dueConfirmed: done, dueOn: values.dueOn ?? row!.effectiveDueOn }
        : { acknowledged: done ? [...values.acknowledged, code] : values.acknowledged.filter((a) => a !== code) },
      true,
    );
  return (
    <li
      id={`boleto-${values.id}`}
      tabIndex={-1}
      aria-labelledby={heading}
      data-selected={selected || undefined}
      className="space-y-3 rounded-xl border bg-card p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring data-selected:border-primary data-selected:ring-1 data-selected:ring-primary sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h4 id={heading} className="text-sm font-semibold">
            Boleto {number} de {total}
            {values.parcelLabel && (
              <span className="font-normal text-muted-foreground"> · parcela {values.parcelLabel}</span>
            )}
          </h4>
          <p className="text-lg font-bold tracking-tight">
            {row?.effectiveAmount ? <Money value={row.effectiveAmount} /> : "Sem valor"}
            <span className="ml-2 text-sm font-medium tracking-normal">
              {row?.effectiveDueOn ? `vence em ${shortDate(row.effectiveDueOn)}` : "sem vencimento"}
            </span>
          </p>
          <p className="text-xs break-words text-muted-foreground">
            {[
              end ? `código com final ${end}` : "sem linha digitável",
              row?.bankCode && `banco ${row.bankCode}`,
              pages.length > 0 && `página ${pages.join(", ")}${pageOf ? ` de ${pageOf}` : ""}`,
              inline(C.BOLETO_READ_SOURCE_LABELS[values.source]),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Chip tone={status.tone}>{status.text}</Chip>
      </div>

      {!settled && issues.length > 0 && (
        <ul className="space-y-2">
          {issues.map((issue) => (
            <IssueLine
              key={issue.code}
              issue={issue}
              confirmLabel={
                issue.code === "code_missing" ? "Vincular sem a linha digitável" : "Conferi no papel e está certo"
              }
              onConfirm={(done) => acknowledge(issue.code, done)}
            >
              {issue.code === "due_conflict" && row && (
                <span className="mt-2 flex flex-wrap gap-2">
                  {(
                    [
                      [row.printedDueOn, "a impressa"],
                      [row.codeDueOn, "a do código"],
                    ] as const
                  ).map(
                    ([date, from]) =>
                      date && (
                        <Button
                          key={from}
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-auto min-h-9 whitespace-normal"
                          aria-pressed={issue.acknowledged && row.effectiveDueOn === date}
                          onClick={() => onPatch({ dueOn: date, dueConfirmed: true }, true)}
                        >
                          Usar {shortDate(date)}, {from}
                        </Button>
                      ),
                  )}
                </span>
              )}
            </IssueLine>
          ))}
        </ul>
      )}
      {row?.linkedTo && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm break-words">
          Este boleto está em: {row.linkedTo.label}.
        </p>
      )}

      {!open && (missingDue || missingAmount) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {missingDue && (
            <DateField
              label="Vencimento"
              value={values.dueOn}
              onChange={(dueOn) => {
                setTouched((old) => ({ ...old, due: true }));
                onPatch({ dueOn });
              }}
            />
          )}
          {missingAmount && (
            <MoneyField
              label="Valor do boleto"
              value={values.amount}
              onChange={(amount) => {
                setTouched((old) => ({ ...old, amount: true }));
                onPatch({ amount });
              }}
            />
          )}
        </div>
      )}
      {open && (
        <div className="space-y-4 border-t pt-3">
          <TextField
            label="Linha digitável ou código de barras"
            numeric
            max={120}
            value={values.code || null}
            error={
              !stale && row?.codeState === "invalid"
                ? "O código não confere. Compare com o papel e corrija."
                : undefined
            }
            hint="O valor e o vencimento do código preenchem os campos."
            onChange={(code) =>
              onPatch({ code: code ?? "", source: code ? "typed" : "manual", dueOn: null, dueConfirmed: false })
            }
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <DateField
              label="Vencimento"
              value={values.dueOn ?? row?.effectiveDueOn ?? null}
              onChange={(dueOn) => onPatch({ dueOn })}
            />
            {row?.codeAmount ? (
              <div className="space-y-1.5 text-sm">
                <p className="font-medium">Valor do boleto</p>
                <p className="flex min-h-11 items-center">
                  <Money value={row.codeAmount} className="font-semibold" />
                </p>
                <p className="text-xs text-muted-foreground">Vem do código do boleto e não muda.</p>
              </div>
            ) : (
              <MoneyField label="Valor do boleto" value={values.amount} onChange={(amount) => onPatch({ amount })} />
            )}
          </div>
          <details
            className="rounded-lg border px-3"
            open={adjusting}
            onToggle={(e) => setAdjusting(e.currentTarget.open)}
          >
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
              Juros, multa, desconto ou retenção no boleto
            </summary>
            <div className="space-y-3 pb-3">
              <p className="text-sm text-muted-foreground">
                O valor do boleto não muda. Estes campos explicam a diferença para a parcela da nota.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <MoneyField zero label="Juros" value={values.interest} onChange={(v) => onPatch({ interest: v! })} />
                <MoneyField zero label="Multa" value={values.fine} onChange={(v) => onPatch({ fine: v! })} />
                <MoneyField
                  zero
                  label="Desconto ou abatimento"
                  value={values.discount}
                  onChange={(v) => onPatch({ discount: v! })}
                />
                <MoneyField zero label="Retido" value={values.withheld} onChange={(v) => onPatch({ withheld: v! })} />
              </div>
              <TextField
                label="Motivo da diferença"
                max={300}
                value={values.differenceReason}
                onChange={(differenceReason) => onPatch({ differenceReason })}
              />
            </div>
          </details>
          <details className="rounded-lg border px-3">
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">Outros dados do boleto</summary>
            <div className="grid gap-3 pb-3 sm:grid-cols-2">
              <TextField
                label="Nº do documento no boleto"
                max={40}
                value={values.documentRef}
                onChange={(documentRef) => onPatch({ documentRef })}
              />
              <TextField
                label="Parcela"
                max={20}
                placeholder="1/3"
                value={values.parcelLabel}
                onChange={(parcelLabel) => onPatch({ parcelLabel })}
              />
              <TextField
                label="Quem recebe"
                max={160}
                value={values.beneficiaryName}
                onChange={(beneficiaryName) => onPatch({ beneficiaryName })}
              />
              <CnpjField
                label="CNPJ de quem recebe"
                value={values.beneficiaryCnpj}
                onChange={(beneficiaryCnpj) => onPatch({ beneficiaryCnpj })}
              />
              <CnpjField
                label="CNPJ do pagador"
                value={values.payerCnpj}
                onChange={(payerCnpj) => onPatch({ payerCnpj })}
              />
              <TextField
                label="Nosso número"
                max={40}
                value={values.nossoNumero}
                onChange={(nossoNumero) => onPatch({ nossoNumero })}
              />
            </div>
          </details>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {onView && (
          <Button type="button" size="sm" variant="outline" className="h-9" onClick={onView}>
            <FileSearchIcon aria-hidden="true" />
            Ver no documento
            <span className="sr-only"> o boleto {number}</span>
          </Button>
        )}
        {!settled && (
          <Button type="button" size="sm" variant="outline" className="h-9" aria-expanded={open} onClick={onEdit}>
            <PencilLineIcon aria-hidden="true" />
            {open ? "Fechar os campos" : "Corrigir"}
            <span className="sr-only"> o boleto {number}</span>
          </Button>
        )}
        {row?.state === "excluded" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-9"
            onClick={() => onPatch({ excluded: false }, true)}
          >
            Voltar para a vinculação<span className="sr-only">: boleto {number}</span>
          </Button>
        ) : (
          row?.state !== "linked" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-9"
              onClick={() => (values.fileId ? onPatch({ excluded: true }, true) : onRemove())}
            >
              {values.fileId ? "Deixar fora" : "Tirar"}
              <span className="sr-only"> o boleto {number}</span>
            </Button>
          )
        )}
      </div>
    </li>
  );
}

/** Só um CNPJ completo entra na conferência; pela metade, o campo avisa e nada muda. */
function CnpjField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <TextField
      label={label}
      max={18}
      value={value ? C.formatCnpj(value) : null}
      onChange={(text) => {
        if (!text) onChange(null);
        else {
          const cnpj = C.normalizeCnpj(text);
          if (C.CnpjSchema.safeParse(cnpj).success) onChange(cnpj);
        }
      }}
    />
  );
}
