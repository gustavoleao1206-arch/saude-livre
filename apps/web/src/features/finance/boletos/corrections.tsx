"use client";
import { useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, SupplyError } from "@/features/sales/shared";
import { ProblemError } from "@/lib/api/problem";
import type { BoletosData } from "../boletos-data";
import { Money, shortDate } from "../workspace/ui";
import { DateField, MoneyField, TextField } from "./fields";
import { inline } from "./text";

type Parcel = C.FinanceObligation["parcels"][number];
interface Common {
  data: BoletosData;
  onDone: (next: C.FinanceObligation, message: string) => void;
  onClose: () => void;
  /** A conta mudou enquanto a janela estava aberta: a tela de trás traz a versão nova. */
  onConflict: () => void;
}
export const isConflict = (e: unknown) => e instanceof ProblemError && e.status === 409;
export const UPDATED = "Trouxemos os dados novos desta conta. Confira e tente de novo, ou feche esta janela.";
const REASON = "Escreva o motivo, com ao menos 3 letras.";

function ReasonForm({
  title,
  description,
  label,
  children,
  problem,
  onSubmit,
  onClose,
  onConflict,
}: {
  title: string;
  description: string;
  label: string;
  children?: ReactNode;
  /** O que falta além do motivo. */
  problem?: string | null;
  onSubmit: (reason: string) => Promise<void>;
  onClose: () => void;
  onConflict: () => void;
}) {
  const [reason, setReason] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const short = (reason ?? "").length < 3;
  return (
    <Modal title={title} description={description} onClose={onClose}>
      <form
        method="post"
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (busy || short || problem) return;
          setBusy(true);
          setError(undefined);
          onSubmit(reason!)
            .catch((e: unknown) => {
              setError(e);
              if (isConflict(e)) onConflict();
            })
            .finally(() => setBusy(false));
        }}
      >
        {children}
        <TextField
          label="Motivo"
          max={300}
          value={reason}
          hint="Fica no histórico da conta."
          error={tried && short ? REASON : undefined}
          onChange={setReason}
        />
        {tried && problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
        <SupplyError error={error} />
        {isConflict(error) && <p className="text-sm">{UPDATED}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={busy}>
            {label}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function UndoDialog({
  operation,
  data,
  onDone,
  onClose,
  onConflict,
}: Common & { operation: C.FinanceTitleOperation }) {
  return (
    <ReasonForm
      title={`Desfazer: ${inline(C.TITLE_OPERATION_KIND_LABELS[operation.kind])}`}
      description="As parcelas e os boletos voltam ao que eram antes. O total da compra não muda, e tudo fica no histórico."
      label="Desfazer"
      onSubmit={async (reason) => onDone(await data.undo(operation.id, { reason }), "Mudança desfeita.")}
      onClose={onClose}
      onConflict={onConflict}
    />
  );
}

export function RemoveDialog({ parcel, data, onDone, onClose, onConflict }: Common & { parcel: Parcel }) {
  return (
    <ReasonForm
      title="Tirar o boleto"
      description="A parcela continua na conta com o mesmo valor, sem boleto. Use quando o boleto é de outra compra."
      label="Tirar o boleto"
      onSubmit={async (reason) =>
        onDone(
          await data.removeBoleto(parcel.boleto!.id, { version: parcel.title.version, reason }),
          "Boleto tirado da conta. A parcela continua, sem boleto.",
        )
      }
      onClose={onClose}
      onConflict={onConflict}
    />
  );
}

/** O boleto novo no lugar do vencido ou renegociado. A parcela não muda de valor: a diferença vai explicada. */
export function ReplaceDialog({
  parcel,
  today,
  data,
  onDone,
  onClose,
  onConflict,
}: Common & { parcel: Parcel; today: string }) {
  const owed = parcel.boleto!.principal;
  const [code, setCode] = useState<string | null>(null);
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const [typedDue, setTypedDue] = useState<string | null>(null);
  /** A data diferente da do código que a pessoa conferiu no papel. Mudou a data, confere de novo. */
  const [confirmedDue, setConfirmedDue] = useState<string | null>(null);
  const [extra, setExtra] = useState({ interest: "0.00", fine: "0.00", discount: "0.00", withheld: "0.00" });
  const parsed = code ? C.parsePaymentCode(code, today) : null;
  const read = parsed?.ok ? parsed : null;
  const amount = read?.amount ?? typedAmount;
  const dueOn = typedDue ?? read?.dueOn ?? null;
  const codeDue = read?.dueOn ?? null;
  const dueDiffers = codeDue !== null && dueOn !== null && dueOn !== codeDue;
  const covered = amount
    ? C.moneyToCents(amount) -
      C.moneyToCents(extra.interest) -
      C.moneyToCents(extra.fine) +
      C.moneyToCents(extra.discount) +
      C.moneyToCents(extra.withheld)
    : null;
  const difference = covered === null ? null : covered - C.moneyToCents(owed);
  const problem = !code
    ? "Informe a linha digitável do boleto novo."
    : !read
      ? "O código não confere. Compare com o papel e corrija."
      : !amount
        ? "Informe o valor do boleto novo."
        : !dueOn
          ? "Informe o vencimento do boleto novo."
          : dueDiffers && confirmedDue !== dueOn
            ? "O vencimento é diferente do que está no código. Confira no papel e marque a confirmação."
            : difference !== 0n
              ? "Explique a diferença em juros, multa, desconto ou retenção até ela zerar."
              : null;
  return (
    <ReasonForm
      title="Trocar o boleto"
      description="Use quando o boleto venceu ou foi renegociado. O anterior fica no histórico, e o valor da parcela não muda."
      label="Trocar o boleto"
      problem={problem}
      onSubmit={async (reason) =>
        onDone(
          await data.replaceBoleto(parcel.boleto!.id, {
            version: parcel.title.version,
            paymentCode: code!,
            amount: read?.amount ? null : typedAmount,
            dueOn: dueOn!,
            dueConfirmed: dueDiffers,
            ...extra,
            reason,
          }),
          "Boleto trocado. O anterior ficou no histórico.",
        )
      }
      onClose={onClose}
      onConflict={onConflict}
    >
      <p className="text-sm">
        Boleto atual: <Money value={parcel.boleto!.amount} className="font-semibold" />, vence em{" "}
        {shortDate(parcel.boleto!.dueOn)}. A parcela é de <Money value={owed} className="font-semibold" />.
      </p>
      <TextField
        label="Linha digitável do boleto novo"
        numeric
        max={120}
        value={code}
        error={code && !read ? "O código não confere. Compare com o papel e corrija." : undefined}
        onChange={setCode}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <DateField label="Vencimento novo" value={dueOn} onChange={setTypedDue} />
        {read?.amount ? (
          <div className="space-y-1.5 text-sm">
            <p className="font-medium">Valor do boleto novo</p>
            <p className="flex min-h-11 items-center">
              <Money value={read.amount} className="font-semibold" />
            </p>
          </div>
        ) : (
          <MoneyField label="Valor do boleto novo" value={typedAmount} onChange={setTypedAmount} />
        )}
        {(
          [
            ["interest", "Juros"],
            ["fine", "Multa"],
            ["discount", "Desconto ou abatimento"],
            ["withheld", "Retido"],
          ] as const
        ).map(([key, label]) => (
          <MoneyField
            key={key}
            zero
            label={label}
            value={extra[key]}
            onChange={(v) => setExtra((old) => ({ ...old, [key]: v ?? "0.00" }))}
          />
        ))}
      </div>
      {dueDiffers && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            checked={confirmedDue === dueOn}
            onChange={(e) => setConfirmedDue(e.target.checked ? dueOn : null)}
          />
          O código diz {shortDate(codeDue)}. Conferi no papel: vence em {shortDate(dueOn)}.
        </label>
      )}
      {difference !== null && (
        <p role="status" className="text-sm font-medium">
          {difference === 0n ? (
            "O boleto novo fecha com a parcela."
          ) : (
            <>
              Diferença para a parcela: <Money value={C.centsToMoney(difference)} />.
            </>
          )}
        </p>
      )}
    </ReasonForm>
  );
}
