"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext } from "react-hook-form";
import { toast } from "sonner";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { InventoryReader } from "./scan/inventory-reader";
import { DailyCheck } from "./daily-check";
import { PendingInventoryFields, PendingInventoryCounts } from "./pending/inventory";

import { PendingLoadState } from "./pending/states";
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
  Filter,
} from "./shared";
import { count } from "./center/common";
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
    [open, setOpen] = useState(false),
    [scope, setScope] = useState(""),
    [opening, setOpening] = useState(false),
    [error, setError] = useState("");
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.inventories({ unitId, cursor, scope: (scope || undefined) as C.StockInventoryScope | undefined }),
      [stock, unitId, scope],
    ),
  );
  async function openDaily() {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      try {
        const inventory = await stock.openInventory({ unitId, scope: "daily" });
        router.push(`/estoque/inventarios/${inventory.id}#contagem`);
      } catch (error) {
        if (!(error instanceof ProblemError) || error.code !== "stock.inventory_open") throw error;
        const active =
          (await stock.inventories({ unitId, status: "open" })).items[0] ??
          (await stock.inventories({ unitId, status: "submitted" })).items[0];
        const message = "Já existe um inventário em andamento nesta unidade.";
        if (active) {
          toast.info(message);
          router.push(`/estoque/inventarios/${active.id}#contagem`);
        } else setError(message + " Atualize a lista para conferir a situação.");
      }
    } catch (error) {
      setError(problemMessage(error));
    } finally {
      setOpening(false);
    }
  }
  return (
    <>
      {can("stock.count") && (
        <div className="flex flex-wrap gap-3">
          <Button disabled={opening} onClick={() => setOpen(true)}>
            Abrir inventário
          </Button>
          <Button disabled={opening} variant="outline" onClick={() => void openDaily()}>
            Conferir o dia
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <Filter
        label="Tipo de inventário"
        value={scope}
        onChange={setScope}
        options={{ "": "Todos", ...C.STOCK_INVENTORY_SCOPE_LABELS }}
      />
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
          <p>
            {C.STOCK_INVENTORY_SCOPE_LABELS[r.scope]} · {dateLabel(r.day)}
          </p>
          <p className={r.status === "closed" ? "font-medium text-success" : undefined}>
            {C.STOCK_INVENTORY_STATUS_LABELS[r.status]}
          </p>
          {r.status === "submitted" && !r.canApprove && (
            <p className="text-sm">Só quem aprova pode cancelar a contagem enviada</p>
          )}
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
            remove={
              r.status === "submitted" && !r.canApprove
                ? undefined
                : {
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
                  }
            }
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
    [scannedLot, setScannedLot] = useState(""),
    [action, setAction] = useState<"submit" | "approve" | "cancel" | null>(null),
    [result, setResult] = useState(""),
    [incomplete, setIncomplete] = useState<{ detail: string; attempt: number }>(),
    [saving, setSaving] = useState(false),
    [updated, setUpdated] = useState<C.StockInventory>();
  const data = useLoad(useCallback(() => stock.inventory(id), [stock, id]));
  const r = updated?.id === id && (!data.data || updated.version > data.data.version) ? updated : data.data;
  const inventoryUnitId = r?.unitId;
  const daily = r?.scope === "daily";
  const readOnly = r?.unitId !== unitId;
  const lots = useLoad(
    useCallback(
      async () => ({
        balances: inventoryUnitId
          ? await allPages((cursor) =>
              stock.balances({ unitId: inventoryUnitId, cursor, ...(daily ? { includeEmpty: "true" as const } : {}) }),
            )
          : [],
        openVials:
          inventoryUnitId && daily
            ? await allPages((cursor) => stock.openVials({ unitId: inventoryUnitId, cursor }))
            : [],
        products: await allPages((cursor) => catalog.listProducts({ cursor })),
      }),
      [stock, inventoryUnitId, catalog, daily],
    ),
  );
  const pending = useLoad(
    useCallback(
      () =>
        inventoryUnitId && !daily && r?.status === "open"
          ? allPages((cursor) => stock.pendingItems({ unitId: inventoryUnitId, status: "open", cursor }))
          : Promise.resolve([]),
      [stock, inventoryUnitId, daily, r?.status],
    ),
  );
  const countLots =
    lots.data?.balances
      .filter(
        (b) => !daily || b.onHand > 0 || r?.dayLots.includes(b.lot.id) || r?.counts.some((c) => c.lot.id === b.lot.id),
      )
      .map((b) => b.lot) ?? [];
  const busy = saving || data.loading || lots.loading || pending.loading;
  const missingLot = countLots.find(
    (lot) => r?.dayLots.includes(lot.id) && !r.counts.some((c) => c.lot.id === lot.id),
  )?.id;
  useEffect(() => {
    if (!incomplete || busy || action) return;
    // Aguarda a restauração de foco do diálogo antes de apontar a contagem pendente.
    const timer = setTimeout(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>("[data-count-lot]")).find(
        (element) => element.dataset.countLot === missingLot,
      );
      (row?.querySelector<HTMLInputElement>("input") ?? document.getElementById("daily-check-error"))?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [incomplete, busy, action, missingLot]);
  const schema = z
    .object({
      version: z.number(),
      existing: z.array(z.object({ lotId: z.string(), countedDoses: z.number().nullable() })),
      pending: z.array(
        z.object({
          pendingItemId: z.string(),
          countedDoses: z.number().int().min(0, "Informe zero ou mais doses").max(1_000_000).nullable(),
        }),
      ),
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
    .transform((v): C.StockInventoryCountsRequest => ({
      version: v.version,
      counts: [
        ...v.existing.filter((c) => c.countedDoses !== null).map((c) => ({ ...c, countedDoses: c.countedDoses! })),
        ...v.found,
        ...v.pending.filter((c) => c.countedDoses !== null).map((c) => ({ ...c, countedDoses: c.countedDoses! })),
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
          <p className={r.status === "closed" ? "text-success" : undefined}>
            {C.STOCK_INVENTORY_SCOPE_LABELS[r.scope]} · {dateLabel(r.day)}
          </p>
          {r.status === "submitted" && !r.canApprove && (
            <Notice>Só quem aprova pode cancelar a contagem enviada</Notice>
          )}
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
            remove={
              r.status === "submitted" && !r.canApprove
                ? undefined
                : {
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
                  }
            }
          />

          {readOnly && <Notice>Para contar ou decidir, troque para a unidade {r.unitName}</Notice>}
          {r.status === "open" ? (
            <>
              <Notice>
                Contagem cega: informe apenas o que foi contado.{" "}
                {count(r.uncountedLots, "lote ainda sem contagem", "lotes ainda sem contagem")}.
              </Notice>
              {!daily && r.uncountedPendingItems > 0 && (
                <p>
                  {count(r.uncountedPendingItems, "cadastro pendente sem contagem", "cadastros pendentes sem contagem")}
                </p>
              )}
              <LoadState state={lots} />
              {!daily && <PendingLoadState state={pending} />}
              {incomplete && (
                <p id="daily-check-error" tabIndex={-1} role="alert" className="text-danger">
                  {incomplete.detail}
                </p>
              )}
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
              {!readOnly && can("stock.count") && lots.data && pending.data && !pending.loading && !pending.error && (
                <div id="contagem">
                  <StockForm
                    key={`${r.version}:${countLots.map((lot) => lot.id).join(":")}:${pending.data.map((p) => p.id).join(":")}`}
                    disabled={busy}
                    schema={schema}
                    label="Salvar contagem parcial"
                    defaults={{
                      version: r.version,
                      pending: pending.data.map((item) => ({
                        pendingItemId: item.id,
                        countedDoses: r.pendingCounts.find((c) => c.pendingItem.id === item.id)?.countedDoses ?? null,
                      })),
                      existing: countLots.map((l) => ({
                        lotId: l.id,
                        countedDoses: r.counts.find((c) => c.lot.id === l.id)?.countedDoses ?? null,
                      })),
                      found: r.counts
                        .filter((c) => c.foundLot && !countLots.some((l) => l.id === c.lot.id))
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
                        setIncomplete(undefined);
                        data.reload();
                        lots.reload();
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <InventoryReader lots={countLots} products={lots.data.products} onSelect={setScannedLot} />
                    {daily ? (
                      <DailyCheck
                        scannedLot={scannedLot}
                        lots={countLots}
                        dayLots={r.dayLots}
                        openVials={lots.data.openVials}
                      />
                    ) : (
                      <div className="grid gap-4 sm:grid-cols-2">
                        {countLots.map((l, i) => (
                          <div
                            key={l.id}
                            data-count-lot={l.id}
                            className={`rounded-lg border p-4 ${scannedLot === l.id ? "ring-2 ring-primary bg-secondary" : ""}`}
                          >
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
                    )}
                    {!daily && <PendingInventoryFields items={pending.data} />}
                    <FoundLots products={lots.data.products} />
                  </StockForm>
                </div>
              )}
              {!daily && (readOnly || !can("stock.count")) && <PendingInventoryCounts counts={r.pendingCounts} />}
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
                  ...(r.counts.some((c) => c.expectedDoses !== null)
                    ? ["Esperado", "Diferença", "Aplicações no dia"]
                    : []),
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
                          {c.difference !== null && c.difference < 0 && (
                            <div className="mt-2 space-y-2">
                              <p>Confira as doses aplicadas e não registradas</p>
                              <Link className="block underline" href={`/estoque?lote=${c.lot.id}`}>
                                Pessoas vacinadas com este lote
                              </Link>
                              <Link className="block underline" href="/aplicacoes">
                                Fila de aplicação
                              </Link>
                            </div>
                          )}
                        </td>
                        <td>
                          {c.dayApplications === null ? "—" : new Intl.NumberFormat("pt-BR").format(c.dayApplications)}
                        </td>
                      </>
                    )}
                    <td>
                      <Stamp value={c.counted} />
                    </td>
                  </tr>
                ))}
              </Table>
              {!daily && <PendingInventoryCounts counts={r.pendingCounts} />}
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
                      ? daily
                        ? next.status === "closed"
                          ? "Conferência fechada: tudo bateu"
                          : "Conferência enviada: há diferença, e quem aprova foi avisado"
                        : "Inventário submetido para aprovação"
                      : "Inventário cancelado",
                );
                setAction(null);
                data.reload();
              } catch (error) {
                if (!(error instanceof ProblemError) || error.code !== "stock.daily_check_incomplete") throw error;
                setIncomplete((previous) => ({ detail: problemMessage(error), attempt: (previous?.attempt ?? 0) + 1 }));
                setAction(null);
                data.reload();
                lots.reload();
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
            {action === "submit" && !daily && r.uncountedLots > 0 && (
              <Notice>
                {count(
                  r.uncountedLots,
                  "lote sem contagem não será ajustado",
                  "lotes sem contagem não serão ajustados",
                )}
              </Notice>
            )}
            {action === "submit" && !daily && r.uncountedPendingItems > 0 && (
              <Notice>
                {count(r.uncountedPendingItems, "cadastro pendente sem contagem", "cadastros pendentes sem contagem")}
              </Notice>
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
