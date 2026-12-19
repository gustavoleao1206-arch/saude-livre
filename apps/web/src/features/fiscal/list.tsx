"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  FiscalPage,
  FiscalBadges,
  useFiscal,
  useCursor,
  ListState,
  Filter,
  Table,
  dateTime,
  formatMoney,
} from "./shared";
export function FiscalListPage() {
  return (
    <FiscalPage title="Notas emitidas">
      <FiscalList />
    </FiscalPage>
  );
}
function FiscalList() {
  const { api, unitId, timezone, session } = useFiscal();
  const [status, setStatus] = useState("");
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        api.documents({
          unitId,
          status: status ? C.FiscalDocumentStatusSchema.parse(status) : undefined,
          cursor,
          limit: 30,
        }),
      [api, unitId, status],
    ),
  );
  return (
    <section className="surface min-w-0 space-y-5 p-4 sm:p-6" aria-label="Notas da unidade">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <h2 className="font-semibold">{session.units.find((u) => u.id === unitId)?.name}</h2>
          <Filter
            label="Situação"
            value={status}
            onChange={setStatus}
            options={{ "": "Todas", ...C.FISCAL_DOCUMENT_STATUS_LABELS }}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" disabled={list.busy} onClick={list.reload}>
            Atualizar
          </Button>
          {session.networkPermissions.includes("fiscal.export") && (
            <Button asChild variant="outline">
              <Link href="/contabil/exportacao">Exportação contábil</Link>
            </Button>
          )}
        </div>
      </div>
      <Table
        caption="Notas fiscais da unidade ativa"
        labels={["Número", "Venda", "Tomador", "Valor", "Situação", "Emissão"]}
      >
        {list.items.map((d) => (
          <tr key={d.id}>
            <td>
              <Link
                className="font-medium underline"
                href={`/fiscal/${d.id}`}
                aria-label={`Abrir nota ${d.number ?? "na fila"} da venda ${d.sale.number ?? "sem número"}`}
              >
                {d.number ?? "Sem número"}
              </Link>
            </td>
            <td>
              <span className="block">{d.sale.number ?? "—"}</span>
              {d.dose && <span className="block text-xs text-muted-foreground">Dose: {d.dose.vaccine}</span>}
            </td>
            <td className="max-w-64 break-words">{d.taker.name}</td>
            <td className="whitespace-nowrap">{formatMoney(d.amount)}</td>
            <td>
              <FiscalBadges document={d} />
            </td>
            <td>{d.issuedAt ? dateTime(d.issuedAt, timezone) : "Ainda não emitida"}</td>
          </tr>
        ))}
      </Table>
      <ListState list={list} />
    </section>
  );
}
