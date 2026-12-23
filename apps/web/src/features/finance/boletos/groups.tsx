"use client";
import Link from "next/link";
import { useCallback, useId, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyError, useDebounced, useLoad } from "@/features/sales/shared";
import type { BoletosData } from "../boletos-data";
import { situationOf } from "../workspace/title-view";
import { Chip, Details, Money, SearchBox, shortDate } from "../workspace/ui";
import { TextField } from "./fields";
import { IssueLine } from "./rows";
import {
  APPROVAL_TEXT,
  boletos,
  brl,
  inline,
  obligationDue,
  obligationName,
  parcels,
  SPLITTER_CANNOT_APPROVE,
  toObligation,
} from "./text";

/** A nota, do jeito que a pessoa a reconhece no papel. */
export function ObligationHeading({
  target,
  level = "h3",
}: {
  target: C.FinanceObligationSummary;
  level?: "h3" | "h4";
}) {
  const Heading = level;
  const state = situationOf(target);
  return (
    <div className="min-w-0 space-y-1">
      <Heading className="font-semibold break-words">
        {target.counterparty.name} · {obligationName(target)}
      </Heading>
      <p className="text-sm break-words text-muted-foreground">
        {[
          target.series && `série ${target.series}`,
          target.unitName,
          target.counterpartyCnpj && `CNPJ ${C.formatCnpj(target.counterpartyCnpj)}`,
          `emitida em ${shortDate(target.issuedOn)}`,
          obligationDue(target),
          target.parcels > 1 && parcels(target.parcels),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          Saldo <Money value={target.openAmount} className="font-semibold" />
        </span>
        <Chip tone={state.tone}>{state.text}</Chip>
      </p>
    </div>
  );
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? "font-semibold" : "text-muted-foreground"}>{label}</dt>
      <dd className={strong ? "font-semibold" : "font-medium"}>
        <Money value={value} />
      </dd>
    </div>
  );
}

export function ParcelList({ items }: { items: readonly C.BoletoPlanParcel[] }) {
  return (
    <ol className="divide-y text-sm">
      {items.map((p) => (
        <li key={p.number} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
          <span>
            <span className="font-medium">
              {p.number}ª · {p.dueOn ? shortDate(p.dueOn) : "sem vencimento"}
            </span>{" "}
            <span className="text-muted-foreground">· {C.BOLETO_PARCEL_STATE_LABELS[p.state]}</span>
          </span>
          <Money value={p.amount} className="font-medium" />
        </li>
      ))}
    </ol>
  );
}

/** Uma nota e o que os boletos fazem nela. O total da compra é sempre o mesmo. */
export function GroupCard({
  group,
  reason,
  reasonNeeded,
  stale,
  onTarget,
  onRelease,
  children,
}: {
  group: C.BoletoPlanGroup;
  /** O motivo escrito das divergências aceitas. */
  reason: string | null;
  reasonNeeded: boolean;
  stale: boolean;
  onTarget: (patch: (t: C.BoletoDraftTargetValues) => Partial<C.BoletoDraftTargetValues>, now?: boolean) => void;
  /** "Não é esta nota": tirar os boletos dela. Sem isto, a nota não se troca aqui. */
  onRelease?: () => void;
  children: ReactNode;
}) {
  const heading = useId();
  const n = group.rowIds.length;
  const manual = group.identification === "person";
  const own = group.identification === "explicit_target";
  const blocked = group.issues.some((i) => i.level === "block");
  const acknowledge = (issue: C.BoletoIssue, done: boolean) =>
    onTarget(
      (t) =>
        issue.code === "remainder"
          ? { confirmedRemainder: done ? group.remainder : null }
          : {
              acknowledged: done
                ? [...t.acknowledged.filter((a) => a !== issue.code), issue.code]
                : t.acknowledged.filter((a) => a !== issue.code),
            },
      true,
    );
  return (
    <section aria-labelledby={heading} className="space-y-4 rounded-xl border p-3 sm:p-4">
      <div className="space-y-2">
        <p id={heading} className="text-sm font-semibold">
          {manual ? "Nota escolhida por você" : own ? "Nota desta vinculação" : "Nota localizada"}
          {!manual && !own && (
            <span className="font-normal text-muted-foreground">
              : {inline(C.BOLETO_IDENTIFICATION_LABELS[group.identification])}
            </span>
          )}
        </p>
        <ObligationHeading target={group.target} />
        {onRelease && (
          <Button type="button" variant="link" size="sm" className="h-auto min-h-8 px-0" onClick={onRelease}>
            Não é esta nota
          </Button>
        )}
      </div>

      <dl
        aria-label="Resumo da vinculação"
        className="space-y-1.5 rounded-lg bg-muted/60 px-3 py-2.5 text-sm"
        aria-busy={stale}
      >
        <Line label="Saldo atual da compra" value={group.openBefore} />
        {C.moneyToCents(group.alreadyLinked) > 0n && (
          <Line label="Já vinculado a boletos" value={group.alreadyLinked} />
        )}
        <Line
          label={`Total ${n === 1 ? "do boleto novo" : `dos ${String(n)} boletos novos`}`}
          value={group.newAmount}
        />
        {C.moneyToCents(group.withoutBoleto) > 0n && (
          <Line label="Saldo que fica sem boleto" value={group.withoutBoleto} />
        )}
        <Line label="Diferença" value={group.difference} />
        <Line strong label="Saldo depois da vinculação" value={group.openAfter} />
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">Situação depois</dt>
          <dd className="text-right font-medium">{APPROVAL_TEXT[group.approval]}</dd>
        </div>
      </dl>
      {!blocked && (
        <p className="text-sm">
          {group.mode === "attach"
            ? "Só liga os boletos às parcelas que já existem. Os valores não mudam, e o vencimento de cada parcela passa a ser o do boleto."
            : `Divide o mesmo saldo em ${parcels(group.parcels.length)}, com os vencimentos dos boletos. O total da compra não muda.`}
          {group.mode === "schedule" && group.approval === "pending" && ` ${SPLITTER_CANNOT_APPROVE}`}
        </p>
      )}
      {group.losesApproval && (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm">
          Esta conta já estava aprovada. Depois de vincular, ela espera de novo a aprovação de outra pessoa.
        </p>
      )}

      {group.issues.length > 0 && (
        <ul className="space-y-2">
          {group.issues.map((issue) => (
            <IssueLine
              key={issue.code}
              issue={issue}
              confirmLabel={
                issue.code === "remainder"
                  ? "Confirmo que este saldo fica sem boleto por enquanto"
                  : issue.code === "parcels_reorganized"
                    ? "Confirmo as parcelas novas"
                    : undefined
              }
              onConfirm={(done) => acknowledge(issue, done)}
            />
          ))}
        </ul>
      )}
      {children}
      {(reason !== null || reasonNeeded) && (
        <TextField
          label="Motivo da divergência aceita"
          max={300}
          value={reason}
          hint="Fica no histórico da conta, para quem aprovar."
          error={!stale && reasonNeeded && !reason ? "Escreva por que está certo vincular assim mesmo." : undefined}
          onChange={(text) => onTarget(() => ({ reason: text }))}
        />
      )}
      <Details
        title="Como ficam as parcelas"
        aside={parcels(group.parcels.length)}
        open={group.parcels.length !== n || undefined}
      >
        <ParcelList items={group.parcels} />
      </Details>
    </section>
  );
}

/** Uma conta sugerida ou achada na busca. Sugerir nunca vincula: quem escolhe é a pessoa. */
function Candidate({
  candidate,
  count,
  onChoose,
}: {
  candidate: C.BoletoCandidate;
  count: number;
  onChoose: () => void;
}) {
  const { target, reasons, selectable } = candidate;
  return (
    <li className="space-y-3 rounded-xl border p-3 sm:p-4">
      <ObligationHeading target={target} level="h4" />
      {reasons.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {reasons.map((r) => (
            <li key={r} className="rounded-md bg-info-soft px-2 py-1 text-xs font-medium">
              {C.BOLETO_CANDIDATE_REASON_LABELS[r]}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {selectable ? (
          <Button type="button" className="h-auto min-h-10 whitespace-normal" disabled={count === 0} onClick={onChoose}>
            Usar esta nota {count > 1 ? `para os ${String(count)} boletos` : "para o boleto"}
            <span className="sr-only">: {obligationName(target)}</span>
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            {target.status === "cancelled" ? "Conta cancelada" : "Conta já paga"}: aparece só para consulta.
          </p>
        )}
        {/* Outra aba: a conferência continua aberta aqui. */}
        <Link
          className="inline-flex min-h-10 items-center text-sm text-link underline"
          href={`/financeiro/titulos/${target.id}`}
          target="_blank"
        >
          Ver a conta<span className="sr-only"> {obligationName(target)} em outra aba</span>
        </Link>
      </div>
    </li>
  );
}

/** Boletos sem destino provado: as sugestões, a busca e, à parte, a despesa nova. */
export function UnassignedCard({
  cluster,
  rows,
  data,
  unitId,
  onChoose,
  onNewExpense,
  children,
}: {
  cluster: C.BoletoUnassigned;
  rows: readonly { readonly id: string; readonly number: number; readonly amount: string | null }[];
  data: BoletosData;
  unitId: string;
  onChoose: (rowIds: readonly string[], targetId: string) => void;
  onNewExpense?: (rowIds: readonly string[]) => void;
  children: ReactNode;
}) {
  const heading = useId();
  const n = rows.length;
  /** Os boletos que são de outra nota: ficam aqui, para a escolha seguinte. */
  const [apart, setApart] = useState<readonly string[]>([]);
  const chosen = rows.filter((r) => !apart.includes(r.id)).map((r) => r.id);
  const choose = (targetId: string) => onChoose(chosen, targetId);
  const found = cluster.candidates.length > 0;
  const clue = cluster.candidates.some((c) =>
    c.reasons.some((r) => r !== "same_supplier" && r !== "same_company" && r !== "no_due_date"),
  );
  const [searching, setSearching] = useState(!found);
  const numbers = rows.map((r) => r.number);
  const which = n === 1 ? `Boleto ${String(numbers[0])}` : `Boletos ${numbers.join(", ")}`;
  return (
    <section aria-labelledby={heading} className="space-y-4 rounded-xl border border-warning/50 p-3 sm:p-4">
      <div className="space-y-1">
        <h3 id={heading} className="font-semibold">
          {found ? "Confirme a nota" : "Nenhuma conta encontrada"}
          <span className="sr-only">: {which}</span>
        </h3>
        <p className="text-sm text-muted-foreground">
          {found
            ? clue
              ? `${which}: ${cluster.candidates.length === 1 ? "esta conta parece" : "estas contas parecem"} ser a da compra, mas falta uma prova no documento. Compare e escolha.`
              : `${which}: ${cluster.candidates.length === 1 ? "esta conta é do mesmo fornecedor e ainda espera boleto" : "estas contas são do mesmo fornecedor e ainda esperam boleto"}, mas nada no documento diz qual é a certa. Compare com o papel ou busque pelo número.`
            : `${which}: não achamos em Contas a pagar a nota ${n === 1 ? "deste boleto" : "destes boletos"}. Busque pelo número, pelo fornecedor ou pelo CNPJ.`}
        </p>
      </div>
      {children}
      {n > 1 && (
        <fieldset className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
          <legend className="float-left mb-1 w-full font-medium">
            São todos da mesma nota? Desmarque os que são de outra.
          </legend>
          <div className="clear-both flex flex-wrap gap-x-5">
            {rows.map((r) => (
              <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={!apart.includes(r.id)}
                  onChange={(e) =>
                    setApart((old) => (e.target.checked ? old.filter((id) => id !== r.id) : [...old, r.id]))
                  }
                />
                Boleto {r.number}
                {r.amount && ` · ${brl(r.amount)}`}
              </label>
            ))}
          </div>
          {chosen.length === 0 && (
            <p role="alert" className="text-danger">
              Marque ao menos um boleto para escolher a nota.
            </p>
          )}
        </fieldset>
      )}
      {found && (
        <ul className="space-y-3">
          {cluster.candidates.map((c) => (
            <Candidate key={c.target.id} candidate={c} count={chosen.length} onChoose={() => choose(c.target.id)} />
          ))}
        </ul>
      )}
      {searching ? (
        <TargetSearch data={data} unitId={unitId} count={chosen.length} onChoose={choose} />
      ) : (
        <Button type="button" variant="outline" onClick={() => setSearching(true)}>
          Buscar outra nota
        </Button>
      )}
      {onNewExpense && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm">
            <strong className="font-semibold">Esta compra ainda não está em Contas a pagar?</strong> Só então cadastre
            uma despesa. O sistema confere de novo se ela já existe.
          </p>
          <Button type="button" variant="outline" disabled={chosen.length === 0} onClick={() => onNewExpense(chosen)}>
            Cadastrar nova despesa
          </Button>
        </div>
      )}
    </section>
  );
}

function TargetSearch({
  data,
  unitId,
  count,
  onChoose,
}: {
  data: BoletosData;
  unitId: string;
  count: number;
  onChoose: (targetId: string) => void;
}) {
  const [text, setText] = useState("");
  const settled = useDebounced(text.trim());
  const enough = settled.length >= 2;
  const state = useLoad(
    useCallback(
      () => (enough ? data.targets({ unitId, search: settled }) : Promise.resolve([] as C.BoletoCandidate[])),
      [data, unitId, settled, enough],
    ),
  );
  const items = state.data ?? [];
  return (
    <div className="space-y-3">
      <SearchBox
        label="Buscar a nota em Contas a pagar"
        placeholder="Número da nota, fornecedor ou CNPJ"
        value={text}
        onChange={setText}
      />
      <SupplyError error={state.error} reload={state.reload} />
      <p role="status" className="text-sm text-muted-foreground">
        {!enough
          ? "Digite ao menos 2 letras ou números."
          : state.loading
            ? "Buscando…"
            : items.length === 0
              ? "Nenhuma conta encontrada com esta busca."
              : items.length === 1
                ? "1 conta encontrada."
                : `${String(items.length)} contas encontradas.`}
      </p>
      {items.length > 0 && (
        <ul className="space-y-3">
          {items.map((c) => (
            <Candidate key={c.target.id} candidate={c} count={count} onChoose={() => onChoose(c.target.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** O que foi vinculado, com o saldo que continuou igual. */
export function LinkOutcome({ outcome }: { outcome: C.BoletoLinkOutcome }) {
  return (
    <li className="space-y-1 rounded-xl border bg-success-soft p-4">
      <p className="font-semibold">
        {boletos(outcome.boletos)} {outcome.boletos === 1 ? "vinculado" : "vinculados"} {toObligation(outcome.target)}.
        Saldo mantido em <Money value={outcome.balance} />.
      </p>
      <p className="text-sm">
        {outcome.approval === "pending"
          ? "Nada foi pago. A conta espera a aprovação de outra pessoa."
          : outcome.approval === "review"
            ? "Nada foi pago. A conta continua a conferir."
            : "Nada foi pago. A aprovação da conta continua valendo."}
        {C.moneyToCents(outcome.withoutBoleto) > 0n && (
          <>
            {" "}
            Ainda sem boleto: <Money value={outcome.withoutBoleto} />.
          </>
        )}
      </p>
    </li>
  );
}
