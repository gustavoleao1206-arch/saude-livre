"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, SupplyError } from "@/features/sales/shared";
import type { BoletosData } from "../boletos-data";
import { addMonthsClamped } from "../calculations";
import { Money } from "../workspace/ui";
import { DateField, Labelled, MoneyField } from "./fields";
import { Input } from "@/components/ui/input";
import { isConflict, UPDATED } from "./corrections";
import { brl, obligationName, SPLITTER_CANNOT_APPROVE } from "./text";

interface Parcel {
  readonly key: string;
  readonly dueOn: string | null;
  readonly amount: string | null;
}
const parcel = (dueOn: string | null, amount: string | null): Parcel => ({ key: crypto.randomUUID(), dueOn, amount });
const cents = (v: string | null) => (v === null ? 0n : C.moneyToCents(v));

/** Partes iguais, com os centavos que sobram na primeira, um mês depois da outra. A pessoa ajusta o que quiser. */
export const splitBalance = (balance: string, count: number, firstDueOn: string | null): Parcel[] =>
  C.splitInstallments(C.moneyToCents(balance), count).map((value, i) =>
    parcel(firstDueOn && addMonthsClamped(firstDueOn, i), C.centsToMoney(value)),
  );

/** Dividir o saldo que ainda não tem boleto. A soma é sempre a do saldo: nada entra nem sai da compra. */
export function ScheduleDialog({
  obligation,
  data,
  onDone,
  onClose,
  onConflict,
}: {
  /** Sempre a mais nova: quando a conta muda em outra tela, as versões e o saldo daqui acompanham. */
  obligation: C.FinanceObligation;
  data: BoletosData;
  onDone: (next: C.FinanceObligation) => void;
  onClose: () => void;
  /** A conta mudou enquanto isto estava aberto: a tela de trás traz a versão nova. */
  onConflict: () => void;
}) {
  const balance = obligation.withoutBoleto;
  const free = obligation.parcels.filter((p) => p.state === "without_boleto");
  const [items, setItems] = useState<readonly Parcel[]>(() =>
    free.length > 1
      ? free.map((p) => parcel(p.title.dueOn, p.title.openAmount))
      : splitBalance(balance, 2, free[0]?.title.dueOn ?? null),
  );
  const [count, setCount] = useState(String(items.length));
  const [first, setFirst] = useState<string | null>(items[0]?.dueOn ?? null);
  const [error, setError] = useState<unknown>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const total = items.reduce((sum, p) => sum + cents(p.amount), 0n);
  const rest = C.moneyToCents(balance) - total;
  const empty = items.some((p) => cents(p.amount) === 0n);
  const reason = empty
    ? "Informe o valor de cada parcela."
    : rest > 0n
      ? `Faltam ${brl(C.centsToMoney(rest))} para fechar o saldo.`
      : rest < 0n
        ? `As parcelas passam ${brl(C.centsToMoney(-rest))} do saldo.`
        : null;
  const patch = (key: string, change: Partial<Parcel>) =>
    setItems((old) => old.map((p) => (p.key === key ? { ...p, ...change } : p)));
  const approved = obligation.parcels.some((p) => p.state === "without_boleto" && p.title.status === "approved");
  const reviewing = obligation.summary.status === "to_review";
  return (
    <Modal
      title="Parcelar o saldo"
      description="Divide o saldo sem boleto desta mesma conta. O total da compra não muda, e nada é pago."
      onClose={onClose}
    >
      <form
        method="post"
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          if (reason) {
            setProblem(reason);
            return;
          }
          setBusy(true);
          setError(undefined);
          data
            .schedule(obligation.summary.id, {
              versions: obligation.parcels.map((p) => ({ titleId: p.title.id, version: p.title.version })),
              parcels: items.map((p) => ({ dueOn: p.dueOn, amount: p.amount! })),
            })
            .then(onDone, (e: unknown) => {
              setError(e);
              if (isConflict(e)) onConflict();
            })
            .finally(() => setBusy(false));
        }}
      >
        <p className="text-sm">
          {obligation.summary.counterparty.name} · {obligationName(obligation.summary)}. Saldo sem boleto:{" "}
          <Money value={balance} className="font-semibold" />
        </p>
        <div className="grid items-end gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto]">
          <Labelled label="Parcelas">
            {(a11y) => (
              <Input
                {...a11y}
                className="h-11"
                type="number"
                min={1}
                max={C.MAX_MANUAL_TITLE_INSTALLMENTS}
                value={count}
                onChange={(e) => setCount(e.target.value)}
              />
            )}
          </Labelled>
          <DateField label="Primeiro vencimento" value={first} onChange={setFirst} />
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              const n = Number(count);
              if (!Number.isInteger(n) || n < 1 || n > C.MAX_MANUAL_TITLE_INSTALLMENTS) {
                setProblem(`Use de 1 a ${String(C.MAX_MANUAL_TITLE_INSTALLMENTS)} parcelas.`);
                return;
              }
              setProblem("");
              setItems(splitBalance(balance, n, first));
            }}
          >
            Dividir por igual
          </Button>
        </div>
        <ol aria-label="Parcelas" className="space-y-3">
          {items.map((p, i) => (
            <li key={p.key} className="rounded-xl border p-3">
              <fieldset className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
                <legend className="mb-2 text-sm font-semibold">Parcela {i + 1}</legend>
                <DateField
                  label="Vencimento"
                  hint={p.dueOn ? undefined : "Pode ficar em branco até o boleto chegar."}
                  value={p.dueOn}
                  onChange={(dueOn) => patch(p.key, { dueOn })}
                />
                <MoneyField label="Valor" value={p.amount} onChange={(amount) => patch(p.key, { amount })} />
                {items.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11 sm:mt-6"
                    onClick={() => setItems((old) => old.filter((o) => o.key !== p.key))}
                  >
                    Tirar<span className="sr-only"> a parcela {i + 1}</span>
                  </Button>
                )}
              </fieldset>
            </li>
          ))}
        </ol>
        <Button
          type="button"
          variant="outline"
          disabled={items.length >= C.MAX_MANUAL_TITLE_INSTALLMENTS}
          onClick={() => setItems((old) => [...old, parcel(null, rest > 0n ? C.centsToMoney(rest) : null)])}
        >
          Mais uma parcela
        </Button>
        <p role="status" className="text-sm font-medium">
          Soma: <Money value={C.centsToMoney(total)} /> de <Money value={balance} />.{" "}
          {reason ?? "A soma fecha com o saldo."}
        </p>
        {approved && (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm">
            Esta conta já estava aprovada. Mudar os valores das parcelas pede de novo a aprovação de outra pessoa.
          </p>
        )}
        {!reviewing && <p className="text-sm text-muted-foreground">{SPLITTER_CANNOT_APPROVE}</p>}
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
        <SupplyError error={error} />
        {isConflict(error) && <p className="text-sm">{UPDATED}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={busy}>
            Parcelar o saldo
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}
