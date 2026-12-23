"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import {
  CommercePage,
  formatMoney,
  ListState,
  LoadState,
  optionsFor,
  Section,
  SupplyBadge,
  useCommerce,
  useCursor,
  useLoad,
} from "@/features/sales/shared";
import { formatDate } from "@/lib/format";
import { AdvancesWorkspace } from "./workspace/advances";
import { FinanceSwitch } from "./workspace/frame";
import { AdvanceMonthFilter, Filter, ResponsiveFinanceTable, unitToday, validAdvanceMonth } from "./shared";

/** O que foi pago e ainda não virou dose aplicada (ADR-0055). Nenhum nome de pessoa: só a venda, a unidade e os valores. */
export function CustomerAdvancesPage() {
  return (
    <FinanceSwitch
      next={<AdvancesWorkspace />}
      classic={
        <CommercePage title="Adiantamento de clientes" finance permission="finance.read">
          <CustomerAdvances />
        </CommercePage>
      }
    />
  );
}

const signed = (value: string) =>
  value.startsWith("-") ? `−\u00a0${formatMoney(value.slice(1))}` : formatMoney(value);
/** O valor que sai da conta: o estorno (negativo) volta a somar. */
const outgoing = (value: string) =>
  value.startsWith("-") ? `+\u00a0${formatMoney(value.slice(1))}` : `−\u00a0${formatMoney(value)}`;
const change = (value: string) =>
  value.startsWith("-") ? `−\u00a0${formatMoney(value.slice(1))}` : `+\u00a0${formatMoney(value)}`;

function CustomerAdvances() {
  const { session, unitId, timezone, network, canAt } = useCommerce();
  const current = unitToday(timezone).slice(0, 7);
  const [unit, setUnit] = useState(network("finance.read") ? "" : unitId);
  const [month, setMonth] = useState(current);
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Filter
          label="Unidade"
          value={unit || "network"}
          onChange={(value) => setUnit(value === "network" ? "" : value)}
          options={{
            ...(network("finance.read") ? { network: "Todas" } : {}),
            ...optionsFor(session.units.filter((u) => canAt(u.id, "finance.read"))),
          }}
        />
        <AdvanceMonthFilter value={month} current={current} onChange={setMonth} />
      </div>
      {validAdvanceMonth(month, current) && <Month key={`${unit}:${month}`} unitId={unit || undefined} month={month} />}
    </>
  );
}

function Month({ unitId, month }: { unitId?: string; month: string }) {
  const { finance } = useCommerce();
  const [situation, setSituation] = useState<C.CustomerAdvanceSituation>("advance");
  const state = useLoad(useCallback(() => finance.customerAdvances({ unitId, month }), [finance, unitId, month]));
  const s = state.data;
  return (
    <>
      <LoadState state={state} />
      {s && (
        <>
          <Section title={`Movimento até ${formatDate(s.until)}`}>
            <p className="text-sm text-muted-foreground">
              O dinheiro recebido antes da vacina fica como adiantamento. Ele vira receita no dia em que a dose é
              aplicada.
            </p>
            <Movement movement={s.total} />
          </Section>
          {s.expired.sales > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
              <p className="min-w-0">
                {s.expired.sales === 1
                  ? "1 venda tem pacote vencido com dose sem uso"
                  : `${s.expired.sales} vendas têm pacote vencido com dose sem uso`}
                : {formatMoney(s.expired.amount)} adiantados. Isso não vira receita sozinho. Combine com o cliente:
                prazo novo ou cancelamento com devolução.
              </p>
              <button type="button" className="font-medium underline" onClick={() => setSituation("expired")}>
                Ver vendas
              </button>
            </div>
          )}
          {s.units.length > 1 && (
            <Section title="Por unidade">
              <ResponsiveFinanceTable
                caption="Adiantamento por unidade"
                labels={[
                  "Unidade",
                  "Saldo inicial",
                  "Recebido",
                  "Devolvido",
                  "Virou receita",
                  "Saldo final",
                  "A receber",
                ]}
              >
                {s.units.map((u) => (
                  <tr key={u.unit.id}>
                    <td className="font-medium">{u.unit.name}</td>
                    <td className="tabular-nums">{formatMoney(u.opening)}</td>
                    <td className="tabular-nums">{signed(u.received)}</td>
                    <td className="tabular-nums">{signed(u.returned)}</td>
                    <td className="tabular-nums">{signed(u.recognized)}</td>
                    <td className="font-medium tabular-nums">{formatMoney(u.closing)}</td>
                    <td className="tabular-nums">{formatMoney(u.receivable)}</td>
                  </tr>
                ))}
              </ResponsiveFinanceTable>
            </Section>
          )}
        </>
      )}
      <Sales key={situation} unitId={unitId} month={month} situation={situation} onSituation={setSituation} />
    </>
  );
}

function Movement({ movement: m }: { movement: C.CustomerAdvanceMovement }) {
  const rows = [
    ["Saldo no início do mês", formatMoney(m.opening)],
    ["Recebido dos clientes", change(m.received)],
    ["Devolvido ou a devolver", outgoing(m.returned)],
    ["Virou receita (doses aplicadas e serviços)", outgoing(m.recognized)],
    ["Doses aplicadas ainda não pagas", change(m.receivableChange)],
  ] as const;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <dl className="divide-y">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-sm">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-lg font-semibold">
          <dt>Adiantamento de clientes</dt>
          <dd className="tabular-nums">{formatMoney(m.closing)}</dd>
        </div>
      </dl>
      <dl className="self-start rounded-lg bg-muted/40 p-4">
        <dt className="text-sm text-muted-foreground">A receber de doses já aplicadas</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatMoney(m.receivable)}</dd>
        <dd className="mt-2 text-sm text-muted-foreground">
          Já é receita, mas o cliente ainda não pagou. Fica fora do adiantamento.
        </dd>
      </dl>
    </div>
  );
}

const empty: Record<C.CustomerAdvanceSituation, { title: string; description: string }> = {
  advance: { title: "Nenhum adiantamento", description: "Tudo o que foi pago até esta data já virou dose aplicada." },
  expired: { title: "Nenhum pacote vencido", description: "Nenhuma venda com adiantamento tem dose vencida sem uso." },
  receivable: { title: "Nada a receber", description: "Todas as doses aplicadas até esta data estão pagas." },
};

function Sales({
  unitId,
  month,
  situation,
  onSituation,
}: {
  unitId?: string;
  month: string;
  situation: C.CustomerAdvanceSituation;
  onSituation: (value: C.CustomerAdvanceSituation) => void;
}) {
  const { finance, canAt } = useCommerce();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await finance.customerAdvanceSales({ unitId, month, situation, cursor, limit: 30 });
        return { ...page, items: page.items.map((row) => ({ ...row, id: row.sale.id })) };
      },
      [finance, unitId, month, situation],
    ),
  );
  const balance = situation === "receivable" ? "A receber" : "Adiantado";
  return (
    <Section title="Venda a venda">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter
          label="Situação"
          value={situation}
          onChange={(value) => onSituation(C.CustomerAdvanceSituationSchema.parse(value))}
          options={C.CUSTOMER_ADVANCE_SITUATION_LABELS}
        />
      </div>
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Vendas do adiantamento"
          labels={["Venda", "Unidade", "Recebido", "Virou receita", balance, "Doses por aplicar", "Validade"]}
        >
          {list.items.map((row) => (
            <tr key={row.sale.id}>
              <td>
                {canAt(row.unit.id, "sales.read") ? (
                  <Link className="font-medium underline" href={`/vendas/${row.sale.id}`}>
                    Venda {row.sale.number}
                  </Link>
                ) : (
                  <span className="font-medium">Venda {row.sale.number}</span>
                )}
                <span className="block text-xs text-muted-foreground">
                  {formatDate(row.confirmedOn)}
                  {row.customerKind === "company" ? " · Empresa" : ""}
                </span>
              </td>
              <td>{row.unit.name}</td>
              <td>
                <span className="block tabular-nums">{formatMoney(row.received)}</span>
                {C.moneyToCents(row.returned) > 0n && (
                  <span className="block text-xs text-muted-foreground">Devolvido: {formatMoney(row.returned)}</span>
                )}
              </td>
              <td className="tabular-nums">{formatMoney(row.recognized)}</td>
              <td className="font-medium tabular-nums">{formatMoney(row.balance)}</td>
              <td className="tabular-nums">{row.openDoses}</td>
              <td>
                {row.usableUntil ? formatDate(row.usableUntil) : row.openDoses ? "Sem prazo" : "—"}
                {row.expired && (
                  <span className="mt-1 block">
                    <SupplyBadge warning>Vencido</SupplyBadge>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState list={list} empty={empty[situation]} />
    </Section>
  );
}
