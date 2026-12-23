"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Cell, Choice, DataTable, Money, Row, shortDate } from "@/features/finance/workspace/ui";

const validity = (t: C.ContractPriceTable) =>
  `${shortDate(t.validFrom)}${t.validTo ? ` a ${shortDate(t.validTo)}` : " em diante"}`;

/** Uma tabela por vigência: a que vale hoje abre primeiro, e as anteriores ficam para consulta. */
export function PriceTable({ contract: c }: { contract: C.CompanyContract }) {
  const tables = c.priceTables;
  const current = tables.find((t) => t.current) ?? tables[0];
  const [chosen, setChosen] = useState<string | null>(null);
  const table = tables.find((t) => String(t.sequence) === chosen) ?? current;
  if (!table || !table.items.length)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {c.status === "draft"
          ? "Nenhum preço ainda. Edite o rascunho e inclua ao menos um."
          : "Nenhum preço registrado."}
      </p>
    );
  const units = c.units.length > 1;
  const singles = table.items.filter((i) => i.itemKind !== "package");
  const packs = table.items.filter((i) => i.itemKind === "package");
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm text-muted-foreground">
        {tables.length > 1 ? (
          <Choice
            label="Tabela"
            value={String(table.sequence)}
            options={tables.map((t) => [
              String(t.sequence),
              `${validity(t)}${t.current ? " (atual)" : t.status === "draft" ? " (rascunho)" : ""}`,
            ])}
            onChange={setChosen}
          />
        ) : (
          <span>Vale de {validity(table)}</span>
        )}
        <span>
          {C.CONTRACT_PRICE_ORIGIN_LABELS[table.origin]}
          {table.approved && ` · aprovada por ${table.approved.name}`}
        </span>
      </div>
      {singles.length > 0 && <Lines title="Dose avulsa e serviços" items={singles} units={units} />}
      {packs.length > 0 && <Lines title="Pacotes, preço do pacote inteiro" items={packs} units={units} packs />}
    </div>
  );
}
function Lines({
  title,
  items,
  units,
  packs = false,
}: {
  title: string;
  items: readonly C.ContractPriceItem[];
  units: boolean;
  packs?: boolean;
}) {
  return (
    <section aria-label={title} className="border-b last:border-b-0">
      <h3 className="px-4 pt-3 text-sm font-semibold">{title}</h3>
      <DataTable
        caption={title}
        columns={[
          { label: packs ? "Pacote" : "Item", kind: "main" },
          ...(packs ? [{ label: "Doses", kind: "date" as const }] : []),
          ...(units ? [{ label: "Unidade", kind: "date" as const }] : []),
          { label: "Preço", kind: "money" },
        ]}
      >
        {items.map((i) => (
          <Row key={C.contractPriceKey(i)}>
            <Cell kind="main">
              <span className="font-medium">{i.itemName}</span>
              <span className="block text-xs break-words text-muted-foreground">
                {[
                  i.itemKind === "service" && "Serviço",
                  i.description && i.description !== i.itemName && `No contrato: ${i.description}`,
                  i.paymentMethod,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Cell>
            {packs && (
              <Cell kind="date" label="Doses">
                {i.quantity}
              </Cell>
            )}
            {units && <Cell kind="date">{i.unitName ?? "Todas"}</Cell>}
            <Cell kind="money" lead>
              <span className="font-semibold">
                <Money value={i.price} />
              </span>
              {(i.listPrice || i.discountPercent) && (
                <span className="block text-xs text-muted-foreground">
                  {i.listPrice && (
                    <>
                      de <Money value={i.listPrice} />
                    </>
                  )}
                  {i.discountPercent && ` ${i.discountPercent.replace(".", ",")}% de desconto`}
                </span>
              )}
            </Cell>
          </Row>
        ))}
      </DataTable>
    </section>
  );
}
