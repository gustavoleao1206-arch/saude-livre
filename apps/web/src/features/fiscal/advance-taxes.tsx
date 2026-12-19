"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import {
  AdvanceMonthFilter,
  Filter,
  ResponsiveFinanceTable,
  unitToday,
  validAdvanceMonth,
} from "@/features/finance/shared";
import { formatDate } from "@/lib/format";
import { FiscalPage, formatMoney, ListState, LoadState, Section, useCursor, useFiscal, useLoad } from "./shared";

export function FiscalAdvanceTaxesPage() {
  return (
    <FiscalPage title="Antecipação de CBS e IBS" advance>
      <AdvanceTaxes />
    </FiscalPage>
  );
}

const money = (value: string) => (value.startsWith("-") ? `−\u00a0${formatMoney(value.slice(1))}` : formatMoney(value));
const cents = (value: string) => (value.startsWith("-") ? -C.moneyToCents(value.slice(1)) : C.moneyToCents(value));
/** CBS e IBS juntos. */
const both = (t: { cbs: string; ibs: string }) => {
  const total = cents(t.cbs) + cents(t.ibs);
  return total < 0n ? `−\u00a0${formatMoney(C.centsToMoney(-total))}` : formatMoney(C.centsToMoney(total));
};

function AdvanceTaxes() {
  const { session, timezone } = useFiscal();
  const current = unitToday(timezone).slice(0, 7);
  const [unitId, setUnitId] = useState("");
  const [month, setMonth] = useState(current);
  // Só o vínculo de rede vê o CNPJ das outras unidades; os demais já recebem só o deles.
  const units = session.networkPermissions.includes("fiscal.read") ? session.units : [];
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {units.length > 1 && (
          <Filter
            label="CNPJ da unidade"
            value={unitId}
            onChange={setUnitId}
            options={{ "": "Todos", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          />
        )}
        <AdvanceMonthFilter value={month} current={current} onChange={setMonth} />
      </div>
      {validAdvanceMonth(month, current) && (
        <Month key={`${unitId}:${month}`} unitId={unitId || undefined} month={month} />
      )}
    </>
  );
}

function Month({ unitId, month }: { unitId?: string; month: string }) {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.advanceTaxes({ unitId, month }), [api, unitId, month]));
  const s = state.data;
  return (
    <>
      <LoadState state={state} />
      {s && (
        <>
          <div className="surface space-y-2 p-4 text-sm sm:p-6">
            {s.testYear && (
              <p className="font-medium">
                2026 é ano de teste: os valores são para conferência. O recolhimento é dispensado a quem cumpre as
                obrigações do período.
              </p>
            )}
            <p>
              O que o cliente paga antes da dose antecipa CBS e IBS. Quando a dose é aplicada, o imposto é acertado pela
              alíquota do dia dela. Cancelamento com devolução desfaz a antecipação.
            </p>
            <p className="text-muted-foreground">Base legal: {C.FISCAL_ADVANCE_TAX_LEGAL_BASIS}.</p>
          </div>
          {s.entities.map((entity) => (
            <Section
              key={entity.legalEntity.id}
              title={`${entity.legalEntity.name} · ${C.formatCnpj(entity.legalEntity.cnpj)}`}
            >
              <EntityTaxes taxes={entity} until={s.until} name={entity.legalEntity.name} />
            </Section>
          ))}
          <Sales unitId={unitId} month={month} />
        </>
      )}
    </>
  );
}

function EntityTaxes({ taxes: t, until, name }: { taxes: C.FiscalAdvanceTaxes; until: string; name: string }) {
  const rows = [
    ["Pago antes da dose", t.advanced, ""],
    ["Doses aplicadas e serviços", t.supplied, ""],
    ["Já antecipado, abatido das doses", t.offset, "−\u00a0"],
    ["Antecipação desfeita por devolução", t.cancelled, "−\u00a0"],
  ] as const;
  const still = [t.advanced, t.supplied, t.offset, t.cancelled, t.balance].every((row) => cents(row.base) === 0n);
  if (still) return <p className="text-sm text-muted-foreground">Nenhum movimento no mês.</p>;
  const overpaid = cents(t.overpaid.cbs) + cents(t.overpaid.ibs) > 0n;
  return (
    <div className="space-y-4">
      <ResponsiveFinanceTable caption={`CBS e IBS do mês: ${name}`} labels={["No mês", "Valor", "CBS", "IBS"]}>
        {rows.map(([label, row, sign]) => (
          <tr key={label}>
            <td>{label}</td>
            <td className="tabular-nums">{money(row.base)}</td>
            <td className="tabular-nums">
              {cents(row.cbs) > 0n ? sign : ""}
              {money(row.cbs)}
            </td>
            <td className="tabular-nums">
              {cents(row.ibs) > 0n ? sign : ""}
              {money(row.ibs)}
            </td>
          </tr>
        ))}
        <tr className="font-semibold">
          <td>Débito do mês</td>
          <td>—</td>
          <td className="tabular-nums">{money(t.debit.cbs)}</td>
          <td className="tabular-nums">{money(t.debit.ibs)}</td>
        </tr>
        <tr>
          <td>Antecipação em aberto em {formatDate(until)}</td>
          <td className="tabular-nums">{money(t.balance.base)}</td>
          <td className="tabular-nums">{money(t.balance.cbs)}</td>
          <td className="tabular-nums">{money(t.balance.ibs)}</td>
        </tr>
      </ResponsiveFinanceTable>
      {overpaid && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          Foi antecipado mais do que as doses deviam: CBS {money(t.overpaid.cbs)} e IBS {money(t.overpaid.ibs)}. Isso
          segue as regras de pagamento a maior e fica fora do débito do mês.
        </p>
      )}
      {cents(t.withoutRule) > 0n && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning">
          {money(t.withoutRule)} ficaram fora da conta: falta a regra de CBS e IBS deste CNPJ na Configuração fiscal.
        </p>
      )}
    </div>
  );
}

function Sales({ unitId, month }: { unitId?: string; month: string }) {
  const { api, session } = useFiscal();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await api.advanceTaxSales({ unitId, month, cursor, limit: 30 });
        return { ...page, items: page.items.map((row) => ({ ...row, id: row.sale.id })) };
      },
      [api, unitId, month],
    ),
  );
  const opens = (id: string) =>
    session.networkPermissions.includes("sales.read") ||
    (session.activeUnitId === id && session.permissions.includes("sales.read"));
  return (
    <Section title="Venda a venda">
      <p className="text-sm text-muted-foreground">CBS e IBS somados, das vendas com movimento no mês.</p>
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Antecipação por venda"
          labels={[
            "Venda",
            "Unidade",
            "Antecipado",
            "Das doses e serviços",
            "Abatido",
            "Desfeito",
            "Débito",
            "Em aberto",
          ]}
        >
          {list.items.map((row) => (
            <tr key={row.sale.id}>
              <td>
                {opens(row.unit.id) ? (
                  <Link className="font-medium underline" href={`/vendas/${row.sale.id}`}>
                    Venda {row.sale.number}
                  </Link>
                ) : (
                  <span className="font-medium">Venda {row.sale.number}</span>
                )}
              </td>
              <td>{row.unit.name}</td>
              <td className="tabular-nums">{both(row.advanced)}</td>
              <td className="tabular-nums">{both(row.supplied)}</td>
              <td className="tabular-nums">{both(row.offset)}</td>
              <td className="tabular-nums">{both(row.cancelled)}</td>
              <td className="font-medium tabular-nums">{both(row.debit)}</td>
              <td className="tabular-nums">{both(row.balance)}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={{ title: "Nenhum movimento no mês", description: "Nenhuma venda teve pagamento, dose ou devolução." }}
      />
    </Section>
  );
}
