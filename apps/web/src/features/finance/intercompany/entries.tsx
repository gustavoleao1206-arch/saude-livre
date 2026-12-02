"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Badge } from "@/components/ui/badge";
import { Section, useCursor, formatMoney } from "@/features/sales/shared";
import { Filter, ResponsiveFinanceTable } from "@/features/finance/shared";
import { formatDateTimeIn } from "@/lib/format";
import { CursorState, Entity, previousMonth, useIntercompany } from "./shared";

export function Entries() {
  const { data, session, today, timezone } = useIntercompany();
  const [month, setMonth] = useState(previousMonth(today));
  const [entity, setEntity] = useState("");
  const [kind, setKind] = useState("");
  const [open, setOpen] = useState(false);
  const validMonth = C.CompetenceSchema.safeParse(month).success;
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        validMonth
          ? data.entries({
              competence: month,
              legalEntityId: entity || undefined,
              kind: kind ? C.IntercompanyEntryKindSchema.parse(kind) : undefined,
              open: open ? "true" : undefined,
              cursor,
              limit: 20,
            })
          : Promise.resolve({ items: [], nextCursor: null }),
      [data, month, entity, kind, open, validMonth],
    ),
  );
  const entities = Object.fromEntries(
    session.units.map((unit) => [
      unit.legalEntityId,
      `${C.formatCnpj(unit.legalEntityCnpj)} · ${unit.legalEntityName}`,
    ]),
  );
  return (
    <Section title="Extrato">
      <div className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Filter label="Mês do extrato" value={month} onChange={setMonth} type="month" />
        <Filter
          label="CNPJ de qualquer lado"
          value={entity}
          onChange={setEntity}
          options={entities}
          emptyLabel="Todos os CNPJs"
        />
        <Filter
          label="Tipo"
          value={kind}
          onChange={setKind}
          options={C.INTERCOMPANY_ENTRY_KIND_LABELS}
          emptyLabel="Todos os tipos"
        />
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={open}
            onChange={(event) => setOpen(event.target.checked)}
            className="size-5 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
          />
          Só em aberto
        </label>
      </div>
      {!validMonth && <p role="alert">Selecione um mês válido.</p>}
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Repasses entre CNPJs"
          labels={[
            "Data",
            "Tipo",
            "Quem recebe",
            "Quem paga",
            "Vacina / transferência e lote",
            "Doses",
            "Custo por dose",
            "Taxa por dose",
            "Valor",
            "Fechamento",
          ]}
        >
          {list.items.map((entry) => (
            <tr key={entry.id}>
              <td>
                {formatDateTimeIn(
                  entry.occurredAt,
                  session.units.find(
                    (unit) => unit.id === (entry.kind === "dose" ? entry.creditor.unit.id : entry.debtor.unit.id),
                  )?.timezone ?? timezone,
                )}
              </td>
              <td>
                {C.INTERCOMPANY_ENTRY_KIND_LABELS[entry.kind]}
                {entry.reversal && <Badge variant="secondary">Estorno</Badge>}
              </td>
              <td>
                <Entity value={entry.creditor} />
              </td>
              <td>
                <Entity value={entry.debtor} />
              </td>
              <td>
                {entry.kind === "transfer" ? `Transferência nº ${entry.transferNumber}` : entry.vaccineName}
                <p>Lote {entry.lot.lotNumber}</p>
              </td>
              <td>
                {entry.doses}
                {entry.reversal && <p>Doses estornadas</p>}
              </td>
              <td>{formatMoney(entry.unitCost, 4)}</td>
              <td>{formatMoney(entry.feePerDose)}</td>
              <td>
                {formatMoney(entry.amount)}
                {entry.reversal && <p>Valor negativo · estorno</p>}
              </td>
              <td>{entry.closing ? `Nº ${entry.closing.number}` : "Em aberto"}</td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      {validMonth && <CursorState list={list} empty="Nenhum repasse neste mês." />}
    </Section>
  );
}
