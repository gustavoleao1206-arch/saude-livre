"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Field, Table, Stamp, doseLabel } from "../shared";
import { PendingIdentity, pendingHref } from "./common";
export function PendingInventoryFields({ items }: { items: C.StockPendingItem[] }) {
  return (
    <section className="min-w-0 space-y-4" aria-labelledby="pending-counts-title">
      <h3 id="pending-counts-title" className="font-semibold">
        Cadastros pendentes
      </h3>
      <p className="text-sm">Contar zero encerra o cadastro pendente na aprovação</p>
      {!items.length && <p>Nenhum cadastro pendente.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {items.map((item, i) => (
          <fieldset key={item.id} className="min-w-0 space-y-3 rounded-lg border p-4">
            <legend className="max-w-full break-words">
              {item.vaccine.name} · {item.sourceDescription}
            </legend>
            <PendingIdentity item={item} />
            <Field name={`pending.${i}.countedDoses`} label="Doses contadas" type="number" />
          </fieldset>
        ))}
      </div>
    </section>
  );
}
export function PendingInventoryCounts({ counts }: { counts: C.StockInventory["pendingCounts"] }) {
  const revealed = counts.some((c) => c.expectedDoses !== null);
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="font-semibold">Cadastros pendentes</h3>
      {!counts.length ? (
        <p>Nenhum cadastro pendente contado.</p>
      ) : (
        <Table
          caption="Contagens dos cadastros pendentes"
          labels={["Cadastro pendente", "Contado", ...(revealed ? ["Esperado", "Diferença"] : []), "Quem contou"]}
        >
          {counts.map((c) => (
            <tr key={c.id}>
              <td>
                <Link className="underline" href={pendingHref(c.pendingItem.id)}>
                  {c.pendingItem.vaccineName}
                </Link>
                <PendingIdentity item={c.pendingItem} />
              </td>
              <td>{doseLabel(c.countedDoses)}</td>
              {revealed && (
                <>
                  <td>{c.expectedDoses === null ? "Não revelado" : doseLabel(c.expectedDoses)}</td>
                  <td>
                    {c.difference === null
                      ? "Não revelada"
                      : `${c.difference > 0 ? "+" : ""}${doseLabel(c.difference)}`}
                  </td>
                </>
              )}
              <td>
                <Stamp value={c.counted} />
              </td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}
