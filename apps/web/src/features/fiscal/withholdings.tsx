"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { linkClass, monthLabel } from "@/features/accounting/shared";
import {
  AdvanceMonthFilter,
  Filter,
  ResponsiveFinanceTable,
  unitToday,
  validAdvanceMonth,
} from "@/features/finance/shared";
import { WithheldAmount } from "@/features/finance/withholdings";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { saveFiscalFile } from "./data";
import { FiscalPage, formatMoney, LoadState, Section, SupplyError, useFiscal, useLoad } from "./shared";

type Side = (typeof C.WITHHOLDING_SIDES)[number];

/** Retenções na fonte do mês, pela data do pagamento (ADR-0057 §6). */
export function FiscalWithholdingsPage() {
  return (
    <FiscalPage
      title="Retenções na fonte"
      description="O que a empresa reteve dos fornecedores e o que os clientes retiveram dela"
      permission="fiscal.read"
    >
      <Withholdings />
    </FiscalPage>
  );
}

function Withholdings() {
  const { session, timezone } = useFiscal();
  const current = unitToday(timezone).slice(0, 7);
  const [unitId, setUnitId] = useState("");
  const [month, setMonth] = useState(current);
  const units = session.networkPermissions.includes("fiscal.read") ? session.units : [];
  return (
    <>
      <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {units.length > 1 && (
          <Filter
            label="Unidade"
            value={unitId}
            onChange={setUnitId}
            options={{ "": "Todas", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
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
  const { api, session } = useFiscal();
  const state = useLoad(useCallback(() => api.withholdings({ unitId, month }), [api, unitId, month]));
  const report = state.data;
  return (
    <>
      <LoadState state={state} />
      {report && (
        <>
          <Section title={`${C.WITHHOLDING_SIDE_LABELS.made}: a recolher`}>
            <Totals side={report.made} empty={`Nenhuma retenção de fornecedor em ${monthLabel(month)}.`} />
            {!!report.made.due.length && <Due groups={report.made.due} />}
            <Rows side="made" list={report.made} />
          </Section>
          <Section title={`${C.WITHHOLDING_SIDE_LABELS.suffered}: a compensar`}>
            <Totals side={report.suffered} empty={`Nenhum cliente reteve imposto em ${monthLabel(month)}.`} />
            {report.suffered.count > 0 && (
              <p className="text-sm text-muted-foreground">
                Guarde o comprovante de cada cliente: é ele que prova o valor na hora de compensar.
              </p>
            )}
            <Rows side="suffered" list={report.suffered} />
          </Section>
          {session.networkPermissions.includes("fiscal.export") && report.made.count + report.suffered.count > 0 && (
            <Export unitId={unitId} month={month} />
          )}
        </>
      )}
    </>
  );
}

function Totals({ side, empty }: { side: C.FiscalWithholdingReport["suffered"]; empty: string }) {
  if (!side.count) return <p className="text-sm">{empty}</p>;
  const unspecified = C.moneyToCents(side.unspecified) > 0n;
  return (
    <>
      <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        {[
          ["Total", side.total] as const,
          ...side.totals.map((t) => [C.WITHHOLDING_TAX_LABELS[t.tax], t.amount] as const),
          ...(unspecified ? [["Sem separação", side.unspecified] as const] : []),
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{formatMoney(value)}</dd>
          </div>
        ))}
      </dl>
      {unspecified && (
        <p className="text-sm text-muted-foreground">
          Sem separação são baixas antigas, gravadas com um valor só. Para separar, estorne a baixa e registre de novo.
        </p>
      )}
    </>
  );
}

function Due({ groups }: { groups: C.FiscalWithholdingReport["made"]["due"] }) {
  return (
    <>
      <ResponsiveFinanceTable
        caption="Vencimento do que foi retido"
        labels={["Tributos", "Valor", "Vencimento", "EFD-Reinf"]}
      >
        {groups.map((group) => (
          <tr key={group.taxes.join()}>
            <td>{group.taxes.map((tax) => C.WITHHOLDING_TAX_LABELS[tax]).join(", ")}</td>
            <td className="tabular-nums">{formatMoney(group.amount)}</td>
            <td className="tabular-nums">{group.dueOn ? formatDate(group.dueOn) : "Conforme o município"}</td>
            <td>{group.taxes[0] && C.REINF_EVENTS[group.taxes[0]] ? C.REINF_EVENTS[group.taxes[0]] : "Não vai"}</td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
      <p className="text-sm text-muted-foreground">
        O CRM prepara os valores. O contador escolhe a natureza do rendimento, transmite a EFD-Reinf e gera a guia.
      </p>
    </>
  );
}

function Rows({ side, list }: { side: Side; list: C.FiscalWithholdingReport["suffered"] }) {
  const { session } = useFiscal();
  if (!list.rows.length) return null;
  const opens = (unitId: string) =>
    session.networkPermissions.includes("finance.read") ||
    (session.activeUnitId === unitId && session.permissions.includes("finance.read"));
  return (
    <>
      <ResponsiveFinanceTable
        caption={C.WITHHOLDING_SIDE_LABELS[side]}
        labels={["Pago em", side === "made" ? "Fornecedor" : "Cliente", "Unidade", "Documento", "Bruto", "Retido"]}
      >
        {list.rows.map((row) => (
          <tr key={row.settlementId}>
            <td className="tabular-nums">{formatDate(row.settledOn)}</td>
            <td className="[overflow-wrap:anywhere]">
              {opens(row.unit.id) ? (
                <Link className={linkClass} href={`/financeiro/titulos/${row.titleId}`}>
                  {row.party.name}
                </Link>
              ) : (
                <span className="font-medium">{row.party.name}</span>
              )}
              <span className="block text-xs text-muted-foreground">
                {row.party.cnpj ? C.formatCnpj(row.party.cnpj) : "Sem CNPJ no cadastro"}
              </span>
            </td>
            <td>{row.unit.name}</td>
            <td className="[overflow-wrap:anywhere]">{row.documentNumber ?? "—"}</td>
            <td className="tabular-nums">{formatMoney(row.gross)}</td>
            <td className="tabular-nums">
              <WithheldAmount value={row.withheld} items={row.items} />
            </td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
      {list.count > list.rows.length && (
        <p className="text-sm text-muted-foreground">
          Mostrando {list.rows.length} de {list.count}. Os totais e o arquivo trazem todas.
        </p>
      )}
    </>
  );
}

const FORMATS = { xlsx: "Excel (.xlsx)", csv: "CSV (.csv)" } as const;
function Export({ unitId, month }: { unitId?: string; month: string }) {
  const { api } = useFiscal();
  const [side, setSide] = useState<Side>("made");
  const [format, setFormat] = useState<keyof typeof FORMATS>("xlsx");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  const reset = () => {
    setError(undefined);
    setSaved(false);
  };
  async function download() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      saveFiscalFile(await api.downloadWithholdings({ unitId, month, side, format }));
      setSaved(true);
    } catch (error) {
      setError(error);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  const wait = error instanceof ProblemError ? error.problem.retryAfterSeconds : undefined;
  return (
    <Section title="Arquivo para o contador">
      <form
        method="post"
        className="min-w-0 max-w-3xl space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <legend className="sr-only">O que baixar</legend>
          <Filter
            label="Lista"
            value={side}
            onChange={(v) => {
              setSide(v as Side);
              reset();
            }}
            options={C.WITHHOLDING_SIDE_LABELS}
          />
          <Filter
            label="Formato"
            value={format}
            onChange={(v) => {
              setFormat(v as keyof typeof FORMATS);
              reset();
            }}
            options={FORMATS}
          />
        </fieldset>
        <Button type="submit" loading={busy} disabled={busy}>
          Baixar retenções
        </Button>
        <SupplyError error={error} />
        {wait !== undefined && <p className="text-sm">Tente de novo em {Math.ceil(wait / 60)} minutos.</p>}
        <p role="status" className="text-sm">
          {saved ? "Arquivo baixado." : busy ? "Gerando o arquivo…" : ""}
        </p>
      </form>
    </Section>
  );
}
