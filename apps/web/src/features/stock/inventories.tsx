"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  useStock,
  useCursor,
  ListState,
  Section,
  StockForm,
  Field,
  Modal,
  Notice,
  Result,
  Stamp,
  useLoad,
  LoadState,
  useSupplies,
  allPages,
  optionsFor,
  dateLabel,
  doseLabel,
  Table,
} from "./shared";
export function InventoriesPage() {
  return (
    <StockPage title="Inventários">
      <Inventories />
    </StockPage>
  );
}
function Inventories() {
  const { stock, unitId, can } = useStock(),
    router = useRouter(),
    [open, setOpen] = useState(false);
  const list = useCursor(useCallback((cursor?: string) => stock.inventories({ unitId, cursor }), [stock, unitId]));
  return (
    <>
      {can("stock.count") && <Button onClick={() => setOpen(true)}>Abrir inventário</Button>}
      <ListState list={list} />
      {list.items.map((r) => (
        <article key={r.id} className="surface space-y-3 p-5">
          <h2 className="font-semibold">
            <Link
              className="underline"
              aria-label={`Inventário · ${r.unitName} — ${r.id}`}
              href={`/estoque/inventarios/${r.id}`}
            >
              Inventário · {r.unitName}
            </Link>
          </h2>
          <p>{C.STOCK_INVENTORY_STATUS_LABELS[r.status]}</p>
          <Stamp value={r.opened} />
          <RecordControls
            label={`Inventário ${r.unitName}`}
            edit={{
              onSelect: () => router.push(`/estoque/inventarios/${r.id}#contagem`),
              disabledReason:
                r.unitId !== unitId
                  ? "Troque para a unidade do inventário."
                  : !can("stock.count")
                    ? "Sem permissão para contar."
                    : r.status !== "open"
                      ? "A contagem só pode ser alterada no inventário aberto."
                      : null,
            }}
            remove={{
              effect: "cancel",
              recordName: "este inventário",
              reason: { kind: "text" },
              disabledReason:
                r.unitId !== unitId
                  ? "Troque para a unidade do inventário."
                  : !(can("stock.count") || can("stock.adjust"))
                    ? "Sem permissão para cancelar inventários."
                    : !["open", "submitted"].includes(r.status)
                      ? "Este inventário não pode mais ser cancelado."
                      : null,
              onConfirm: async (reason) => {
                await stock.cancelInventory(r.id, { version: r.version, reason });
                list.reload();
              },
            }}
          />
        </article>
      ))}
      {open && (
        <Modal title="Abrir inventário" onClose={() => setOpen(false)}>
          <Notice>A contagem é cega. Só pode haver um inventário em andamento nesta unidade.</Notice>
          <StockForm
            schema={C.StockInventoryCreateRequestSchema}
            defaults={{ unitId }}
            onSave={async (v) => {
              const r = await stock.openInventory(v);
              router.push(`/estoque/inventarios/${r.id}`);
              setOpen(false);
            }}
          >
            <p>Confirme a abertura na unidade ativa.</p>
          </StockForm>
        </Modal>
      )}
    </>
  );
}
export function InventoryPage({ id }: { id: string }) {
  return (
    <StockPage title="Contagem de inventário">
      <Inventory id={id} />
    </StockPage>
  );
}
function Inventory({ id }: { id: string }) {
  const { stock, unitId, can } = useStock(),
    { catalog } = useSupplies(),
    [action, setAction] = useState<"submit" | "approve" | "cancel" | null>(null),
    [result, setResult] = useState(""),
    [saving, setSaving] = useState(false),
    [updated, setUpdated] = useState<C.StockInventory>();
  const data = useLoad(useCallback(() => stock.inventory(id), [stock, id]));
  const r = updated?.id === id && (!data.data || updated.version >= data.data.version) ? updated : data.data;
  const inventoryUnitId = r?.unitId;
  const readOnly = r?.unitId !== unitId;
  const lots = useLoad(
    useCallback(
      async () => ({
        lots: inventoryUnitId
          ? (await allPages((cursor) => stock.balances({ unitId: inventoryUnitId, cursor }))).map((b) => b.lot)
          : [],
        products: await allPages((cursor) => catalog.listProducts({ cursor })),
      }),
      [stock, inventoryUnitId, catalog],
    ),
  );
  const busy = saving || data.loading || lots.loading;
  const schema = z
    .object({
      version: z.number(),
      existing: z.array(z.object({ lotId: z.string(), countedDoses: z.number().nullable() })),
      found: z.array(
        z.object({
          newLot: z.object({
            productId: z.string(),
            lotNumber: z.string(),
            expiresOn: z.string().transform((v) => C.expiryFromMonthYear(v) ?? v),
          }),
          countedDoses: z.number(),
        }),
      ),
    })
    .transform((v) => ({
      version: v.version,
      counts: [
        ...v.existing.filter((c) => c.countedDoses !== null).map((c) => ({ ...c, countedDoses: c.countedDoses! })),
        ...v.found,
      ],
    }))
    .pipe(C.StockInventoryCountsRequestSchema);
  return (
    <>
      <LoadState state={data} />
      <Result>{result}</Result>
      {r && (
        <Section title={C.STOCK_INVENTORY_STATUS_LABELS[r.status]}>
          <p>
            {r.unitName} · <Stamp value={r.opened} />
          </p>
          <RecordControls
            label={`Inventário ${r.unitName}`}
            variant="detail"
            edit={{
              onSelect: () => document.getElementById("contagem")?.querySelector("input")?.focus(),
              disabledReason: readOnly
                ? "Troque para a unidade do inventário."
                : !can("stock.count")
                  ? "Sem permissão para contar."
                  : r.status !== "open"
                    ? "A contagem só pode ser alterada no inventário aberto."
                    : busy
                      ? "Aguarde a operação em andamento."
                      : null,
            }}
            remove={{
              effect: "cancel",
              recordName: "este inventário",
              reason: { kind: "text" },
              disabledReason: readOnly
                ? "Troque para a unidade do inventário."
                : !(can("stock.count") || can("stock.adjust"))
                  ? "Sem permissão para cancelar inventários."
                  : !["open", "submitted"].includes(r.status)
                    ? "Este inventário não pode mais ser cancelado."
                    : busy
                      ? "Aguarde a operação em andamento."
                      : null,
              onConfirm: async (reason) => {
                setUpdated(await stock.cancelInventory(id, { version: r.version, reason }));
                setResult("Inventário cancelado");
                data.reload();
              },
            }}
          />

          {readOnly && <Notice>Para contar ou decidir, troque para a unidade {r.unitName}</Notice>}
          {r.status === "open" ? (
            <>
              <Notice>
                Contagem cega: informe apenas o que foi contado. {r.uncountedLots} lotes ainda sem contagem.
              </Notice>
              <LoadState state={lots} />
              {readOnly && (
                <ul aria-label="Contagens registradas" className="space-y-2">
                  {r.counts.map((c) => (
                    <li key={c.id}>
                      Lote {c.lot.lotNumber} — {c.lot.product.vaccineName} {c.lot.product.tradeName}:{" "}
                      {doseLabel(c.countedDoses)}
                    </li>
                  ))}
                </ul>
              )}
              {!readOnly && can("stock.count") && lots.data && (
                <div id="contagem">
                  <StockForm
                    key={r.version}
                    disabled={busy}
                    schema={schema}
                    label="Salvar contagem parcial"
                    defaults={{
                      version: r.version,
                      existing: lots.data.lots.map((l) => ({
                        lotId: l.id,
                        countedDoses: r.counts.find((c) => c.lot.id === l.id)?.countedDoses ?? null,
                      })),
                      found: r.counts
                        .filter((c) => c.foundLot && !lots.data!.lots.some((l) => l.id === c.lot.id))
                        .map((c) => ({
                          newLot: {
                            productId: c.lot.product.id,
                            lotNumber: c.lot.lotNumber,
                            expiresOn: c.lot.expiresOn,
                          },
                          countedDoses: c.countedDoses,
                        })),
                    }}
                    onSave={async (v) => {
                      setSaving(true);
                      try {
                        setUpdated(await stock.saveCounts(id, { ...v, version: r.version }));
                        setResult("Contagem parcial salva");
                        data.reload();
                        lots.reload();
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <div className="grid gap-4 sm:grid-cols-2">
                      {lots.data.lots.map((l, i) => (
                        <div key={l.id} className="rounded-lg border p-4">
                          <p>
                            {l.product.vaccineName} · {dateLabel(l.expiresOn)}
                          </p>
                          <Field
                            name={`existing.${i}.countedDoses`}
                            label={`Lote ${l.lotNumber} — ${l.product.vaccineName} ${l.product.tradeName} — doses contadas`}
                            type="number"
                          />
                        </div>
                      ))}
                    </div>
                    <FoundLots products={lots.data.products} />
                  </StockForm>
                </div>
              )}
              {!readOnly && can("stock.count") && (
                <Button disabled={busy} variant="outline" onClick={() => setAction("submit")}>
                  Submeter contagem
                </Button>
              )}
            </>
          ) : (
            <>
              <Table
                caption="Contagens do inventário"
                labels={[
                  "Lote",
                  "Contado",
                  ...(r.counts.some((c) => c.expectedDoses !== null) ? ["Esperado", "Diferença"] : []),
                  "Quem contou",
                ]}
              >
                {r.counts.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.lot.lotNumber} · {dateLabel(c.lot.expiresOn)}
                    </td>
                    <td>{doseLabel(c.countedDoses)}</td>
                    {c.expectedDoses !== null && (
                      <>
                        <td>{doseLabel(c.expectedDoses)}</td>
                        <td>
                          {c.difference! > 0 ? "+" : ""}
                          {doseLabel(c.difference!)}
                        </td>
                      </>
                    )}
                    <td>
                      <Stamp value={c.counted} />
                    </td>
                  </tr>
                ))}
              </Table>
              {!readOnly && r.canApprove ? (
                <Button disabled={busy} onClick={() => setAction("approve")}>
                  Aprovar inventário
                </Button>
              ) : (
                !readOnly &&
                r.status === "submitted" && (
                  <Notice>Quem contou não aprova. A aprovação exige a permissão de ajuste.</Notice>
                )
              )}
            </>
          )}
        </Section>
      )}
      {action && r && !readOnly && (
        <Modal
          title={
            action === "submit"
              ? "Submeter inventário"
              : action === "approve"
                ? "Aprovar inventário"
                : "Cancelar inventário"
          }
          onClose={() => setAction(null)}
        >
          <StockForm
            key={r.version}
            disabled={busy}
            schema={action === "cancel" ? C.StockInventoryCancelRequestSchema : C.VersionedRequestSchema}
            defaults={{ version: r.version, reason: "" }}
            onSave={async (v) => {
              setSaving(true);
              try {
                const value = { ...v, version: r.version };
                const next =
                  action === "submit"
                    ? await stock.submitInventory(id, value)
                    : action === "approve"
                      ? await stock.approveInventory(id, value)
                      : await stock.cancelInventory(id, value as C.StockInventoryCancelRequest);
                setUpdated(next);
                setResult(
                  action === "approve"
                    ? "Inventário aprovado e ajustes registrados"
                    : action === "submit"
                      ? "Inventário submetido para aprovação"
                      : "Inventário cancelado",
                );
                setAction(null);
                data.reload();
              } finally {
                setSaving(false);
              }
            }}
          >
            <p>
              {action === "approve"
                ? "Os ajustes serão lançados pela diferença registrada no instante de cada contagem."
                : "Confira se deseja continuar."}
            </p>
            {action === "submit" && r.uncountedLots > 0 && (
              <Notice>{r.uncountedLots} lotes sem contagem não serão ajustados</Notice>
            )}
            {action === "cancel" && <Field name="reason" label="Motivo do cancelamento" type="textarea" />}
          </StockForm>
        </Modal>
      )}
    </>
  );
}
function FoundLots({ products }: { products: C.VaccineProduct[] }) {
  const { control } = useFormContext(),
    { fields, append, remove } = useFieldArray({ control, name: "found" });
  return (
    <div className="space-y-4">
      {fields.map((f, i) => (
        <fieldset className="rounded-lg border p-4 space-y-3" key={f.id}>
          <legend>Lote encontrado {i + 1}</legend>
          <Field name={`found.${i}.newLot.productId`} label="Apresentação" options={optionsFor(products)} />
          <Field name={`found.${i}.newLot.lotNumber`} label="Número do lote encontrado" format={C.normalizeLotNumber} />
          <Field name={`found.${i}.newLot.expiresOn`} label="Validade (aaaa-mm-dd ou mês/ano)" />
          <Field name={`found.${i}.countedDoses`} label="Doses encontradas" type="number" />
          <Button type="button" variant="ghost" onClick={() => remove(i)}>
            Remover lote encontrado {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        onClick={() => append({ newLot: { productId: "", lotNumber: "", expiresOn: "" }, countedDoses: 1 })}
      >
        Lote encontrado na contagem
      </Button>
    </div>
  );
}
