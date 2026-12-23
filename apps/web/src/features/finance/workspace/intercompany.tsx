"use client";
import Link from "next/link";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { useFormContext, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import {
  brazilianMoneySchema,
  Field,
  formatMoney,
  Modal,
  moneyInput,
  optionsFor,
  Stamp,
  useCommerce,
  useLoad,
} from "@/features/sales/shared";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { ProblemError } from "@/lib/api/problem";
import { formatDateTimeIn } from "@/lib/format";
import { monthLabel, previousMonth, useIntercompany } from "../intercompany/shared";
import { FinanceFrame, FinanceGate } from "./frame";
import {
  AppliedFilters,
  Balance,
  Cell,
  Chip,
  Choice,
  DataTable,
  Drawer,
  Facts,
  ListFooter,
  Loading,
  Money,
  MonthBox,
  MoreFilters,
  Panel,
  plural,
  Problem,
  Row,
  RowsLoading,
  Segments,
  shortDate,
  Toolbar,
} from "./ui";
import { oneOf, useFinanceUrl, validId } from "./url";
import { useList } from "./use-list";

const TABS = ["saldo", "extrato", "fechamentos"] as const;
const DESCRIPTIONS: Record<(typeof TABS)[number], string> = {
  saldo: "Quem deve a quem, quanto e por quê",
  extrato: "Cada dose e cada transferência que gerou um valor entre os CNPJs",
  fechamentos: "O que foi fechado em cada mês e como está o pagamento",
};
const cents = C.moneyToCents;
const less = (a: string, b: string) => C.centsToMoney(cents(a) - cents(b));
const sum = (...values: string[]) => C.centsToMoney(values.reduce((n, v) => n + cents(v), 0n));
const opposite = (v: string) => C.centsToMoney(-cents(v));
const isZero = (v: string) => cents(v) === 0n;
/** Quem paga a conta de um fechamento: com o valor negativo, os papéis do par se invertem. */
const rolesOf = (pair: C.IntercompanyPositionPair, amount: string) =>
  cents(amount) < 0n
    ? { debtor: pair.creditor, creditor: pair.debtor }
    : { debtor: pair.debtor, creditor: pair.creditor };

export function IntercompanyWorkspace() {
  return (
    <FinanceGate title="Acerto entre CNPJs" permission="finance.read" network>
      <Settlement />
    </FinanceGate>
  );
}
function Settlement() {
  const { data, session, today } = useIntercompany();
  const { params, update } = useFinanceUrl();
  const tab = oneOf(TABS, params.get("aba")) ?? "saldo";
  const last = previousMonth(today);
  const position = useLoad(useCallback(() => data.position(), [data]));
  const month = useLoad(useCallback(() => data.balance(last), [data, last]));
  const [closing, setClosing] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    position.reload();
    month.reload();
    setRevision((r) => r + 1);
  };
  const mayClose = session.networkPermissions.includes("finance.intercompany.close");
  const opened = validId(params.get("fechamento"));
  const between = params.get("em-aberto");
  const openPair = position.data?.pairs.find((p) => pairKey(p) === between);
  return (
    <FinanceFrame
      title="Acerto entre CNPJs"
      description={DESCRIPTIONS[tab]}
      action={
        <Segments
          label="O que ver"
          value={tab}
          options={[
            ["saldo", "Saldo"],
            ["extrato", "Extrato"],
            ["fechamentos", "Fechamentos"],
          ]}
          onChange={(v) => update({ aba: v === "saldo" ? null : v })}
        />
      }
    >
      {mayClose && month.data?.closable && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
          <p className="min-w-0">
            <strong className="font-semibold">{monthLabel(last)} já terminou e ainda não foi fechado.</strong> O
            fechamento cria a conta a pagar em um CNPJ e a conta a receber no outro.
          </p>
          <Button onClick={() => setClosing(true)}>Fechar o mês</Button>
        </div>
      )}
      {tab === "saldo" && (
        <>
          <PositionView state={position} />
          <p className="text-sm text-muted-foreground">
            A dose vale o custo do lote mais a{" "}
            <Link className="text-link underline" href="/financeiro/configuracoes?item=taxa-dose">
              taxa por dose
            </Link>
            .
          </p>
        </>
      )}
      {tab === "extrato" && <Ledger key={revision} />}
      {tab === "fechamentos" && (
        <Closings revision={revision} onClose={mayClose ? () => setClosing(true) : undefined} />
      )}
      {closing && (
        <CloseMonth
          initial={last}
          onClose={() => setClosing(false)}
          onDone={(saved) => {
            setClosing(false);
            refresh();
            toast.success(`Fechamento nº ${saved.number} registrado.`);
          }}
        />
      )}
      {opened && (
        <ClosingDrawer key={opened} id={opened} onClose={() => update({ fechamento: null })} onChange={refresh} />
      )}
      {openPair && !opened && <OpenDrawer pair={openPair} onClose={() => update({ "em-aberto": null })} />}
    </FinanceFrame>
  );
}
const pairKey = (p: C.IntercompanyPositionPair) => [p.debtor.legalEntityId, p.creditor.legalEntityId].join("_");

// ---------------------------------------------------------------- quem deve a quem

/** ADR-0054: entre a Matriz e a Filial da mesma empresa não há cobrança. */
function useOneCompany() {
  const { session } = useIntercompany();
  const [first, ...others] = session.units;
  return !!first && others.every((u) => C.isSameCompany(first.legalEntityCnpj, u.legalEntityCnpj));
}
function PositionView({ state }: { state: { data?: C.IntercompanyPosition; error?: unknown; reload: () => void } }) {
  const pairs = state.data?.pairs;
  const one = useOneCompany();
  return (
    <>
      <Problem state={state} />
      {!pairs && !state.error && <Loading rows={3} />}
      {pairs?.map((p) => (
        <PairPanel key={pairKey(p)} pair={p} />
      ))}
      {pairs && !pairs.length && (
        <Panel>
          <div className="p-4 sm:p-6">
            <EmptyState
              title="Nenhum CNPJ deve ao outro"
              description={
                one
                  ? "Suas unidades são Matriz e Filial da mesma empresa, e entre elas não há cobrança. Esta tela só é usada com CNPJs de empresas diferentes."
                  : "Quando um CNPJ aplicar ou transferir uma dose do outro, o valor aparece aqui."
              }
            />
          </div>
        </Panel>
      )}
    </>
  );
}
function PairPanel({ pair: p }: { pair: C.IntercompanyPositionPair }) {
  const { update } = useFinanceUrl();
  const sources = p.toClose.dose.entries + p.toClose.transfer.entries;
  const even = isZero(p.total);
  // O que soma e o que abate: a conta do saldo, à vista.
  const parts = [p.toClose.amount, ...p.closings.map((c) => c.open)];
  const owed = sum("0.00", ...parts.filter((v) => cents(v) > 0n));
  const offset = sum("0.00", ...parts.filter((v) => cents(v) < 0n));
  return (
    <Panel>
      <div className="space-y-1 p-4 sm:p-5">
        <h2 className="text-base leading-snug font-semibold sm:text-lg">
          {even ? (
            <>
              {p.debtor.name} e {p.creditor.name} estão quites
            </>
          ) : (
            <>
              {p.debtor.name} deve <Money value={p.total} /> a {p.creditor.name}
            </>
          )}
        </h2>
        <p className="text-sm text-muted-foreground">
          Paga: <span className="whitespace-nowrap">{C.formatCnpj(p.debtor.cnpj)}</span>{" "}
          <span aria-hidden="true">·</span> Recebe:{" "}
          <span className="whitespace-nowrap">{C.formatCnpj(p.creditor.cnpj)}</span>
          {!isZero(offset) && (
            <>
              {" "}
              <span aria-hidden="true">·</span> <Money value={owed} /> menos <Money value={offset.replace("-", "")} />{" "}
              que o outro lado devia
            </>
          )}
        </p>
      </div>
      <DataTable
        caption={`Por que ${p.debtor.name} deve a ${p.creditor.name}`}
        columns={[
          { label: "De onde vem", kind: "main" },
          { label: "Unidades", kind: "aux" },
          { label: "Valor", kind: "money" },
          { label: "Falta pagar", kind: "money" },
          { label: "Ação", kind: "action" },
        ]}
      >
        {p.closings.map((c) => {
          const roles = rolesOf(p, c.netAmount);
          return (
            <Row key={c.id}>
              <Cell kind="main">
                <span className="block font-semibold">
                  Fechamento nº {c.number}, {monthLabel(c.competence)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  Vence em {shortDate(c.dueOn)}
                  {roles.debtor !== p.debtor && ` · quem paga é ${roles.debtor.name}`}
                </span>
                {c.unmatched && (
                  <span className="mt-1 block text-xs font-medium text-warning">
                    Falta registrar {formatMoney(c.unmatched.amount)} no lado de quem{" "}
                    {c.unmatched.side === "payable" ? "paga" : "recebe"}
                  </span>
                )}
              </Cell>
              <Cell kind="aux" className="text-muted-foreground">
                {c.debtorUnit.name} <span aria-hidden="true">→</span>
                <span className="sr-only">paga a</span> {c.creditorUnit.name}
              </Cell>
              <Cell kind="money" label="Valor">
                <Money value={c.netAmount} />
              </Cell>
              <Cell kind="money" lead className="font-semibold">
                <Money value={c.open} />
              </Cell>
              <Cell kind="action">
                <Button
                  size="sm"
                  variant={isZero(c.open) ? "outline" : "default"}
                  className="h-9 px-3"
                  aria-label={`Abrir o fechamento nº ${c.number}`}
                  onClick={() => update({ fechamento: c.id })}
                >
                  {isZero(c.open) ? "Abrir" : "Acertar"}
                </Button>
              </Cell>
            </Row>
          );
        })}
        {sources > 0 && (
          <Row>
            <Cell kind="main">
              <span className="block font-semibold">
                Ainda não fechado{p.toClose.since && `, desde ${monthLabel(p.toClose.since)}`}
              </span>
              <span className="block text-xs text-muted-foreground">
                {[
                  p.toClose.dose.entries > 0 && `Doses aplicadas: ${signedMoney(p.toClose.dose.amount)}`,
                  p.toClose.transfer.entries > 0 &&
                    `Transferências de estoque: ${signedMoney(p.toClose.transfer.amount)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Cell>
            <Cell kind="aux" className="text-muted-foreground">
              Entra no próximo fechamento
            </Cell>
            <Cell kind="money" />
            <Cell kind="money" lead className="font-semibold">
              <Money value={p.toClose.amount} />
            </Cell>
            <Cell kind="action">
              <Button
                size="sm"
                variant="outline"
                className="h-9 px-3"
                aria-label="Abrir o que ainda não foi fechado"
                onClick={() => update({ "em-aberto": pairKey(p) })}
              >
                Abrir
              </Button>
            </Cell>
          </Row>
        )}
      </DataTable>
    </Panel>
  );
}
/** O custo tem quatro casas; quando as duas últimas são zero, elas só atrapalham. */
const unitCost = (v: string) => (v.endsWith("00") ? formatMoney(v.slice(0, -2)) : formatMoney(v, 4));
const signedMoney = (v: string) => (v.startsWith("-") ? `−${formatMoney(v.slice(1))}` : formatMoney(v));

/** As linhas de um par que ainda não entraram num fechamento. */
function OpenDrawer({ pair: p, onClose }: { pair: C.IntercompanyPositionPair; onClose: () => void }) {
  return (
    <Drawer title="Ainda não fechado" description={`${p.debtor.name} e ${p.creditor.name}`} onClose={onClose}>
      <Balance
        rows={[
          ["Doses aplicadas", p.toClose.dose.amount],
          ["Transferências de estoque", p.toClose.transfer.amount],
          [`${p.debtor.name} deve`, p.toClose.amount, "total"],
        ]}
      />
      <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
        O pagamento é registrado depois do fechamento do mês, quando nascem a conta a pagar e a conta a receber.
      </p>
      <Panel title="Composição">
        <EntryList
          query={{ legalEntityId: p.debtor.legalEntityId, otherLegalEntityId: p.creditor.legalEntityId, open: "true" }}
          debtorId={p.debtor.legalEntityId}
        />
      </Panel>
    </Drawer>
  );
}

// ---------------------------------------------------------------- as linhas

/** Com `debtorId`, o valor aparece do lado de quem deve: o que o outro devia entra abatendo. */
function EntryList({
  query,
  debtorId,
  ledger = false,
  filtered = false,
  onClear,
}: {
  query: Omit<C.IntercompanyEntryListQuery, "cursor" | "limit">;
  debtorId?: string;
  /** No extrato, cada linha diz em que fechamento entrou; na composição de um deles, não precisa. */
  ledger?: boolean;
  filtered?: boolean;
  onClear?: () => void;
}) {
  const { data, session, timezone } = useIntercompany();
  const key = JSON.stringify(query);
  const list = useList(
    useCallback(
      (cursor?: string) => data.entries({ ...(JSON.parse(key) as C.IntercompanyEntryListQuery), cursor, limit: 30 }),
      [data, key],
    ),
  );
  return (
    <>
      {list.items.length > 0 && (
        <DataTable
          caption="Doses e transferências entre os CNPJs"
          columns={[
            { label: "Data", kind: "date" },
            { label: "O que aconteceu", kind: "main" },
            { label: "Quem paga e quem recebe", kind: "aux" },
            { label: "Valor", kind: "money" },
            ...(ledger ? [{ label: "Fechamento", kind: "aux" as const }] : []),
          ]}
        >
          {list.items.map((e) => {
            // O dia é o da unidade em que a dose saiu.
            const zone =
              session.units.find((u) => u.id === (e.kind === "dose" ? e.creditor : e.debtor).unit.id)?.timezone ??
              timezone;
            return (
              <Row key={e.id}>
                <Cell kind="date">{formatDateTimeIn(e.occurredAt, zone).slice(0, 10)}</Cell>
                <Cell kind="main">
                  <span className="block font-semibold">
                    {e.vaccineName}
                    {e.reversal && " (estorno)"}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {e.kind === "transfer" ? `Transferência nº ${e.transferNumber}` : "Dose aplicada"} · lote{" "}
                    {e.lot.lotNumber} · {plural(Math.abs(e.doses), "dose", "doses")} de {unitCost(e.unitCost)}
                    {!isZero(e.feePerDose) && ` + ${formatMoney(e.feePerDose)} de taxa`}
                  </span>
                </Cell>
                <Cell kind="aux" className="text-muted-foreground">
                  {e.debtor.unit.name} <span aria-hidden="true">→</span>
                  <span className="sr-only">paga a</span> {e.creditor.unit.name}
                </Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={debtorId && e.debtor.legalEntityId !== debtorId ? opposite(e.amount) : e.amount} />
                </Cell>
                {ledger && (
                  <Cell kind="aux" className="text-muted-foreground">
                    {e.closing ? `Fechamento nº ${e.closing.number}` : "Ainda não fechado"}
                  </Cell>
                )}
              </Row>
            );
          })}
        </DataTable>
      )}
      <ListFooter
        list={list}
        noun={["lançamento", "lançamentos"]}
        filtered={filtered}
        onClear={onClear}
        empty={{
          title: "Nenhum lançamento entre os CNPJs",
          description: "Doses aplicadas e transferências entre CNPJs aparecem aqui.",
        }}
      />
    </>
  );
}
const KIND: Record<C.IntercompanyEntryKind, { param: string; label: string }> = {
  dose: { param: "doses", label: "Doses aplicadas" },
  transfer: { param: "transferencias", label: "Transferências" },
};
function Ledger() {
  const { session, today } = useIntercompany();
  const { params, update } = useFinanceUrl();
  const asked = params.get("mes");
  const month = C.CompetenceSchema.safeParse(asked).success ? asked! : null;
  const entity = validId(params.get("cnpj"));
  const kind = C.INTERCOMPANY_ENTRY_KINDS.find((k) => KIND[k].param === params.get("tipo"));
  const open = params.get("situacao") === "em-aberto";
  const entities = [...new Map(session.units.map((u) => [u.legalEntityId, u.legalEntityName])).entries()];
  const filters = [
    month && { key: "mes", label: monthLabel(month) },
    open && { key: "situacao", label: "Ainda não fechado" },
    entity && { key: "cnpj", label: entities.find(([id]) => id === entity)?.[1] ?? "CNPJ escolhido" },
    kind && { key: "tipo", label: KIND[kind].label },
  ].filter((f): f is { key: string; label: string } => !!f);
  const clear = () => update({ mes: null, situacao: null, cnpj: null, tipo: null });
  return (
    <>
      <div className="space-y-2">
        <Toolbar>
          <MonthBox label="Mês" value={month ?? ""} max={today.slice(0, 7)} onChange={(v) => update({ mes: v })} />
          <Choice
            label="Situação"
            value={open ? "em-aberto" : ""}
            options={[
              ["", "Todas"],
              ["em-aberto", "Ainda não fechado"],
            ]}
            onChange={(v) => update({ situacao: v })}
          />
          <MoreFilters count={Number(!!entity) + Number(!!kind)}>
            <Choice
              label="CNPJ"
              value={entity ?? ""}
              options={[["", "Todos"], ...entities]}
              onChange={(v) => update({ cnpj: v })}
            />
            <Choice
              label="Tipo"
              value={kind ? KIND[kind].param : ""}
              options={[
                ["", "Todos"],
                ...C.INTERCOMPANY_ENTRY_KINDS.map((k) => [KIND[k].param, KIND[k].label] as const),
              ]}
              onChange={(v) => update({ tipo: v })}
            />
          </MoreFilters>
        </Toolbar>
        <AppliedFilters
          items={filters.map((f) => ({ ...f, onRemove: () => update({ [f.key]: null }) }))}
          onClear={clear}
        />
      </div>
      <Panel>
        <EntryList
          query={{
            competence: month ?? undefined,
            legalEntityId: entity ?? undefined,
            kind,
            open: open ? "true" : undefined,
          }}
          ledger
          filtered={filters.length > 0}
          onClear={clear}
        />
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- fechamentos

function Closings({ revision, onClose }: { revision: number; onClose?: () => void }) {
  const { data } = useIntercompany();
  const { params, update } = useFinanceUrl();
  const reversed = params.get("situacao") === "estornados";
  const status = reversed ? "reversed" : undefined;
  const list = useList(
    useCallback(
      (cursor?: string) => {
        void revision;
        return data.closings({ cursor, status, limit: 20 });
      },
      [data, status, revision],
    ),
  );
  return (
    <>
      <Toolbar>
        <Choice
          label="Situação"
          value={reversed ? "estornados" : ""}
          options={[
            ["", "Todos"],
            ["estornados", "Estornados"],
          ]}
          onChange={(v) => update({ situacao: v })}
        />
        {onClose && (
          <Button variant="outline" className="ml-auto" onClick={onClose}>
            Fechar um mês
          </Button>
        )}
      </Toolbar>
      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Fechamentos mensais"
            columns={[
              { label: "Vencimento", kind: "date" },
              { label: "Fechamento", kind: "main" },
              { label: "Falta pagar", kind: "money" },
              { label: "Situação", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((c) => {
              const left = openOf(c);
              return (
                <Row key={c.id}>
                  <Cell kind="date">{shortDate(c.dueOn)}</Cell>
                  <Cell kind="main">
                    <span className="block font-semibold">
                      Nº {c.number}, {monthLabel(c.competence)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {c.pairs
                        .filter((p) => !isZero(p.netAmount))
                        .map((p) => `${p.debtor.name} paga ${formatMoney(p.netAmount)} a ${p.creditor.name}`)
                        .join(" · ") || "Os dois lados se compensaram"}
                    </span>
                  </Cell>
                  <Cell kind="money" lead className="font-semibold">
                    <Money value={left} />
                  </Cell>
                  <Cell kind="aux">
                    <ClosingChip closing={c} />
                  </Cell>
                  <Cell kind="action">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 px-3"
                      aria-label={`Abrir o fechamento nº ${c.number}`}
                      onClick={() => update({ fechamento: c.id })}
                    >
                      Abrir
                    </Button>
                  </Cell>
                </Row>
              );
            })}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["fechamento", "fechamentos"]}
          filtered={reversed}
          onClear={() => update({ situacao: null })}
          empty={{
            title: "Nenhum mês fechado",
            description: "No fechamento, o saldo do mês vira uma conta a pagar em um CNPJ e a receber no outro.",
          }}
        />
      </Panel>
    </>
  );
}
/** O que falta nos dois lados juntos; com um lado só baixado, o maior deles. */
const openOf = (c: C.IntercompanyClosing) =>
  sum(
    "0.00",
    ...c.pairs.map((p) => {
      const [a, b] = [p.payable?.openAmount ?? "0.00", p.receivable?.openAmount ?? "0.00"];
      return cents(a) > cents(b) ? a : b;
    }),
  );
function ClosingChip({ closing: c }: { closing: C.IntercompanyClosing }) {
  if (c.status === "reversed") return <Chip>Estornado</Chip>;
  const left = openOf(c);
  if (isZero(left)) return <Chip tone="success">Acertado</Chip>;
  const all = sum("0.00", ...c.pairs.map((p) => p.netAmount));
  return <Chip tone="warning">{cents(left) < cents(all) ? "Acertado em parte" : "A pagar"}</Chip>;
}

function ClosingDrawer({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const { data } = useIntercompany();
  const state = useLoad(useCallback(() => data.closing(id), [data, id]));
  const [paying, setPaying] = useState<C.IntercompanyClosingPair | null>(null);
  const [reversing, setReversing] = useState(false);
  const c = state.data;
  const paid = c?.pairs.some((p) =>
    [p.payable, p.receivable].some((side) => side && side.status !== "cancelled" && side.openAmount !== p.netAmount),
  );
  const done = (message: string) => {
    state.reload();
    onChange();
    toast.success(message);
  };
  return (
    <Drawer
      title={c ? `Fechamento nº ${c.number}, ${monthLabel(c.competence)}` : "Fechamento"}
      description={c ? `Vence em ${shortDate(c.dueOn)}` : "Buscando o fechamento…"}
      onClose={onClose}
    >
      <Problem state={state} />
      {!c && state.loading && <RowsLoading />}
      {c && (
        <>
          {c.pairs.map((p) => (
            <ClosingPair
              key={`${p.debtor.legalEntityId}:${p.creditor.legalEntityId}`}
              closing={c}
              pair={p}
              onPay={() => setPaying(p)}
            />
          ))}
          <Panel title="Composição">
            <EntryList
              query={{ closingId: c.id }}
              debtorId={c.pairs.length === 1 ? c.pairs[0]!.debtor.legalEntityId : undefined}
            />
          </Panel>
          <Facts
            items={[
              ["Fechado por", <Stamp key="f" value={c.closed} />],
              c.note ? ["Observação", c.note] : null,
              c.reversed && ["Estornado por", <Stamp key="e" value={c.reversed} />],
              c.reversed && ["Motivo do estorno", c.reversed.reason],
            ]}
          />
          {c.can.reverse && paid && (
            <p className="text-sm text-muted-foreground">
              Para estornar este fechamento, estorne antes o pagamento na conta a pagar ou na conta a receber.
            </p>
          )}
          {c.can.reverse && !paid && (
            <div>
              <Button variant="outline" onClick={() => setReversing(true)}>
                Estornar o fechamento
              </Button>
              <p className="mt-1 text-xs text-muted-foreground">
                Cancela as duas contas. As doses e transferências voltam para o próximo fechamento.
              </p>
            </div>
          )}
          {paying && (
            <Modal
              title={`Acertar o fechamento nº ${c.number}`}
              description="Registra no sistema o que você pagou no banco. Nenhum dinheiro é movido por aqui."
              onClose={() => setPaying(null)}
            >
              <SettleForm
                closing={c}
                pair={paying}
                onDone={() => {
                  setPaying(null);
                  done("Acerto registrado nos dois CNPJs.");
                }}
              />
            </Modal>
          )}
          {reversing && (
            <Modal
              title={`Estornar o fechamento nº ${c.number}`}
              description="Só outra pessoa, e enquanto nada foi pago."
              onClose={() => setReversing(false)}
            >
              <CommerceForm
                schema={C.IntercompanyClosingReverseSchema}
                defaults={{ version: c.version, reason: "" }}
                label="Estornar"
                onSave={async (v) => {
                  try {
                    await data.reverse(c.id, v);
                  } catch (error) {
                    if (error instanceof ProblemError && error.code === "resource.version_conflict") state.reload();
                    throw error;
                  }
                  setReversing(false);
                  done(`Fechamento nº ${c.number} estornado.`);
                }}
              >
                <Field name="reason" label="Motivo" type="textarea" required help="De 3 a 500 caracteres." />
              </CommerceForm>
            </Modal>
          )}
        </>
      )}
    </Drawer>
  );
}
function ClosingPair({
  closing: c,
  pair: p,
  onPay,
}: {
  closing: C.IntercompanyClosing;
  pair: C.IntercompanyClosingPair;
  onPay: () => void;
}) {
  const { session } = useIntercompany();
  const writes = session.networkPermissions.includes("finance.write");
  const both = p.payable && p.receivable;
  const payable = p.payable?.openAmount ?? "0.00";
  const receivable = p.receivable?.openAmount ?? "0.00";
  const most = cents(payable) < cents(receivable) ? payable : receivable;
  const paid = less(p.netAmount, cents(payable) > cents(receivable) ? payable : receivable);
  const only = !both || payable === receivable ? null : cents(payable) > cents(receivable) ? "payable" : "receivable";
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 className="min-w-0 text-base font-semibold">
          {isZero(p.netAmount) ? (
            <>
              {p.debtor.name} e {p.creditor.name} se compensaram
            </>
          ) : (
            <>
              {p.debtor.name} paga <Money value={p.netAmount} /> a {p.creditor.name}
            </>
          )}
        </h3>
        <ClosingChip closing={{ ...c, pairs: [p] }} />
      </div>
      <Balance
        rows={[
          [`${p.debtor.name} devia`, p.creditAmount],
          [`${p.creditor.name} devia (compensado)`, opposite(p.debitAmount)],
          ["Valor do acerto", p.netAmount, "total"],
          ...(c.status === "closed" && !isZero(p.netAmount)
            ? ([
                ["Já acertado", opposite(paid)],
                ["Falta", less(p.netAmount, paid), "total"],
              ] as const)
            : []),
        ]}
      />
      <Facts
        items={[
          ["Unidade que paga", <TitleOf key="p" unit={p.debtorUnit.name} side={p.payable} label="conta a pagar" />],
          [
            "Unidade que recebe",
            <TitleOf key="r" unit={p.creditorUnit.name} side={p.receivable} label="conta a receber" />,
          ],
        ]}
      />
      {c.status === "closed" && only && (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          Só um lado foi baixado. Falta registrar{" "}
          {formatMoney(
            less(...((only === "payable" ? [payable, receivable] : [receivable, payable]) as [string, string])),
          )}{" "}
          na {only === "payable" ? "conta a pagar" : "conta a receber"}, sem lançar um pagamento novo no outro lado.
        </p>
      )}
      {c.status === "closed" && !isZero(most) && p.payable?.blocked && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
          A conta a pagar ainda precisa da conferência e da aprovação de outra pessoa. Depois disso, o acerto pode ser
          registrado aqui.
        </p>
      )}
      {c.status === "closed" && writes && !isZero(most) && !p.payable?.blocked && (
        <Button onClick={onPay}>Registrar o acerto</Button>
      )}
    </section>
  );
}
function TitleOf({ unit, side, label }: { unit: string; side: C.IntercompanyTitleSide | null; label: string }) {
  return (
    <>
      {unit}
      {side && (
        <Link
          className="flex min-h-6 items-center gap-1 text-xs font-normal text-link underline"
          href={`/financeiro/titulos/${side.titleId}`}
        >
          Ver a {label}
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      )}
    </>
  );
}

// ---------------------------------------------------------------- registrar o acerto

function SettleForm({
  closing: c,
  pair: p,
  onDone,
}: {
  closing: C.IntercompanyClosing;
  pair: C.IntercompanyClosingPair;
  onDone: () => void;
}) {
  const { finance } = useCommerce();
  const { data, today } = useIntercompany();
  const accounts = useLoad(useCallback(() => finance.accounts({ status: "active" }), [finance]));
  const payable = p.payable!.openAmount;
  const receivable = p.receivable!.openAmount;
  const most = cents(payable) < cents(receivable) ? payable : receivable;
  const schema = useMemo(
    () =>
      z
        .object({
          creditorLegalEntityId: z.string(),
          debtorLegalEntityId: z.string(),
          amount: brazilianMoneySchema(),
          settledOn: z.string(),
          debtorAccountId: z.string(),
          creditorAccountId: z.string(),
          reference: z.string(),
        })
        .superRefine((v, ctx) => {
          if (cents(v.amount) > cents(most))
            ctx.addIssue({
              code: "custom",
              path: ["amount"],
              message: `Falta acertar ${formatMoney(most)}. Informe esse valor ou menos.`,
            });
          if (v.settledOn > today)
            ctx.addIssue({ code: "custom", path: ["settledOn"], message: "Informe hoje ou um dia que já passou." });
        })
        .transform(contractInput(C.IntercompanySettlementRequestSchema)),
    [most, today],
  );
  if (!accounts.data) return accounts.error ? <Problem state={accounts} /> : <RowsLoading />;
  const of = (entity: string) =>
    accounts.data!.items.filter((a) => a.legalEntityId === entity && ["bank", "safe"].includes(a.kind));
  const from = of(p.debtor.legalEntityId);
  const to = of(p.creditor.legalEntityId);
  const single = (list: readonly C.FinanceAccount[]) => (list.length === 1 ? list[0]!.id : "");
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        creditorLegalEntityId: p.creditor.legalEntityId,
        debtorLegalEntityId: p.debtor.legalEntityId,
        amount: moneyInput(most),
        settledOn: today,
        debtorAccountId: single(from),
        creditorAccountId: single(to),
        reference: "",
      }}
      label="Registrar o acerto"
      onSave={async (v) => {
        await data.settle(c.id, v);
        onDone();
      }}
    >
      <Field
        name="debtorAccountId"
        label={`Saiu de (${p.debtor.name})`}
        options={optionsFor(from)}
        help={from.length ? undefined : "Este CNPJ não tem banco nem cofre ativo."}
      />
      <Field
        name="creditorAccountId"
        label={`Entrou em (${p.creditor.name})`}
        options={optionsFor(to)}
        help={to.length ? undefined : "Este CNPJ não tem banco nem cofre ativo."}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="amount" label="Valor" type="money" help={`Tudo o que falta: ${formatMoney(most)}.`} />
        <Field name="settledOn" label="Data do pagamento" type="date" />
      </div>
      <Field name="reference" label="Referência (opcional)" help="Como aparece no extrato do banco." />
      <SettleEffect most={most} from={from} to={to} pair={p} />
    </CommerceForm>
  );
}
/** O efeito do acerto, inteiro ou em parte, antes de confirmar. */
function SettleEffect({
  most,
  from,
  to,
  pair: p,
}: {
  most: string;
  from: readonly C.FinanceAccount[];
  to: readonly C.FinanceAccount[];
  pair: C.IntercompanyClosingPair;
}) {
  const { control } = useFormContext();
  const [amount, fromId, toId] = useWatch({
    control,
    name: ["amount", "debtorAccountId", "creditorAccountId"],
  }) as string[];
  const value = brazilianMoneySchema().safeParse(amount);
  if (!value.success || cents(value.data) <= 0n || cents(value.data) > cents(most)) return null;
  const left = less(most, value.data);
  const side = (title: string, account: C.FinanceAccount | undefined, change: string): ReactNode =>
    account &&
    account.balance !== null && (
      <Balance
        rows={[
          [`${account.name}, hoje`, account.balance],
          [title, change],
          ["Fica com", sum(account.balance, change), "total"],
        ]}
      />
    );
  const payer = from.find((a) => a.id === fromId);
  const receiver = to.find((a) => a.id === toId);
  return (
    <section aria-label="Antes e depois" aria-live="polite" className="space-y-2">
      <h3 className="text-sm font-semibold">{isZero(left) ? "Acerto integral" : "Acerto em parte"}: antes e depois</h3>
      <Balance
        rows={[
          [`${p.debtor.name} deve hoje`, most],
          ["Este acerto", opposite(value.data)],
          ["Continua devendo", left, "total"],
        ]}
      />
      {(payer || receiver) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {side("Sai", payer, opposite(value.data))}
          {side("Entra", receiver, value.data)}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        A conta a pagar e a conta a receber baixam juntas. O acerto não cria despesa nem receita nova, e o estorno de um
        lado desfaz o outro.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- fechar o mês

function CloseMonth({
  initial,
  onClose,
  onDone,
}: {
  initial: string;
  onClose: () => void;
  onDone: (closing: C.IntercompanyClosing) => void;
}) {
  const { data, today } = useIntercompany();
  const [month, setMonth] = useState(initial);
  const state = useLoad(useCallback(() => data.balance(month), [data, month]));
  const b = state.data?.competence === month ? state.data : undefined;
  const schema = C.IntercompanyClosingCreateSchema.refine((v) => v.dueOn >= today, {
    path: ["dueOn"],
    message: "O vencimento deve ser hoje ou depois.",
  });
  return (
    <Drawer
      title="Fechar o mês"
      description="O saldo de cada par vira uma conta a pagar em um CNPJ e uma a receber no outro"
      onClose={onClose}
    >
      <div>
        <MonthBox label="Mês" value={month} max={today.slice(0, 7)} onChange={(v) => v && setMonth(v)} />
      </div>
      <Problem state={state} />
      {!b && !state.error && <RowsLoading />}
      {b && (
        <>
          {b.pairs.map((p) => (
            <Balance
              key={`${p.debtor.legalEntityId}:${p.creditor.legalEntityId}`}
              rows={[
                [`${p.debtor.name} deve`, p.creditAmount],
                [`${p.creditor.name} deve (compensa)`, opposite(p.debitAmount)],
                [
                  isZero(p.netAmount) ? "Nada a pagar" : `${p.debtor.name} paga a ${p.creditor.name}`,
                  p.netAmount,
                  "total",
                ],
              ]}
            />
          ))}
          {b.closable ? (
            <>
              <p className="text-sm text-muted-foreground">
                {plural(b.entries, "lançamento entra", "lançamentos entram")}, contando o que sobrou de meses
                anteriores.
              </p>
              <CommerceForm
                key={month}
                schema={schema}
                defaults={{ competence: month, dueOn: today, note: "" }}
                label={`Fechar ${monthLabel(month)}`}
                onSave={async (v) => onDone(await data.close(v))}
              >
                <Field name="dueOn" label="Vencimento" type="date" required help="Hoje ou uma data futura." />
                <Field name="note" label="Observação (opcional)" type="textarea" />
                <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
                  A conta a pagar passa pela conferência e pela aprovação de outra pessoa antes do pagamento.
                </p>
              </CommerceForm>
            </>
          ) : (
            <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
              {b.closing
                ? `${monthLabel(month)} já foi fechado no fechamento nº ${b.closing.number}.`
                : !b.monthEnded
                  ? `${monthLabel(month)} ainda não terminou. O fechamento abre em ${shortDate(C.firstDayAfter(month))}.`
                  : "Não há nada para fechar neste mês."}
            </p>
          )}
        </>
      )}
    </Drawer>
  );
}
