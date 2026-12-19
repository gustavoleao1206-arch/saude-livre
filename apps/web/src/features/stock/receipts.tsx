"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { NfeXmlButton } from "./nfe-xml-button";
import {
  StockPage,
  useStock,
  useSupplies,
  useLoad,
  LoadState,
  useCursor,
  ListState,
  Section,
  StockForm,
  Field,
  Filter,
  Modal,
  Notice,
  Result,
  Stamp,
  SupplyBadge,
  allPages,
  formatMoney,
  doseLabel,
  temperatureLabel,
  dateLabel,
  Table,
} from "./shared";
export function ReceiptsPage() {
  return (
    <StockPage title="Recebimentos">
      <Receipts />
    </StockPage>
  );
}
function Receipts() {
  const { stock, unitId, can } = useStock(),
    { suppliers } = useSupplies();
  const [selected, setSelected] = useState<{ receipt: C.StockReceipt; action: "expiry" | "reversal" }>();
  const [returning, setReturning] = useState(false),
    [result, setResult] = useState("");
  const [supplierId, setSupplier] = useState(""),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [without, setWithout] = useState(false);
  const ss = useLoad(
    useCallback(
      () => (can("suppliers.read") ? allPages((cursor) => suppliers.list({ cursor })) : Promise.resolve([])),
      [suppliers, can],
    ),
  );
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.receipts({
          unitId,
          supplierId: supplierId || undefined,
          from: from || undefined,
          to: to || undefined,
          withoutOrder: without ? "true" : undefined,
          cursor,
        }),
      [stock, unitId, supplierId, from, to, without],
    ),
  );
  return (
    <>
      <Result>{result}</Result>
      <LoadState state={ss} />
      {can("stock.receive") && can("suppliers.read") && (
        <Button variant="outline" onClick={() => setReturning(true)}>
          Devolver ao fornecedor
        </Button>
      )}
      {selected && (
        <ReceiptCorrection
          receipt={selected.receipt}
          action={selected.action}
          onClose={() => setSelected(undefined)}
          onDone={() => {
            setSelected(undefined);
            setResult("Pedido enviado para aprovação.");
            list.reload();
          }}
        />
      )}
      {returning && (
        <Modal title="Devolver ao fornecedor" onClose={() => setReturning(false)}>
          <LoadState state={ss} />
          {ss.data && (
            <SupplierReturn
              suppliers={ss.data}
              onDone={() => {
                setReturning(false);
                setResult("Devolução enviada para aprovação");
                list.reload();
              }}
            />
          )}
        </Modal>
      )}
      {can("stock.receive") && (
        <Button asChild>
          <Link href="/estoque/recebimentos/novo">Novo recebimento</Link>
        </Button>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <Filter
          label="Fornecedor"
          value={supplierId}
          onChange={setSupplier}
          options={{
            "": "Todos",
            ...Object.fromEntries((ss.data ?? []).map((s) => [s.id, s.tradeName ?? s.corporateName])),
          }}
        />
        <Filter label="De" type="date" value={from} onChange={setFrom} />
        <Filter label="Até" type="date" value={to} onChange={setTo} />
      </div>
      <label className="flex gap-2">
        <input type="checkbox" checked={without} onChange={(e) => setWithout(e.target.checked)} />
        Sem pedido
      </label>
      <ListState list={list} />
      {list.items.map((r) => (
        <article key={r.id} className="surface space-y-3 p-5">
          <h2 className="font-semibold">
            <Link className="underline" href={`/estoque/recebimentos/${r.id}`}>
              Nota {r.invoiceNumber} · {r.supplier.name}
            </Link>
          </h2>
          <p>
            {r.itemCount > 0 && `${doseLabel(r.doses)} · `}
            {r.invoiceTotal !== null && `${formatMoney(r.invoiceTotal)} · `}
            {[
              r.itemCount > 0 && plural(r.itemCount, "vacina", "vacinas"),
              r.consumableCount > 0 && plural(r.consumableCount, "insumo", "insumos"),
            ]
              .filter(Boolean)
              .join(" e ")}
          </p>
          <ReceiptBadges receipt={r} />
          <Stamp value={r.received} />
          <DeferredRecordControls label={`Nota ${r.invoiceNumber}`} load={() => stock.receipt(r.id)}>
            {(receipt) => receiptControls(receipt, can("stock.receive"), (action) => setSelected({ receipt, action }))}
          </DeferredRecordControls>
        </article>
      ))}
    </>
  );
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function ReceiptBadges({
  receipt: r,
}: {
  receipt: Pick<C.StockReceipt, "quarantine" | "arrivalOutOfRange" | "reversed" | "withoutOrder">;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {r.quarantine && <SupplyBadge warning>Quarentena</SupplyBadge>}
      {r.arrivalOutOfRange && <SupplyBadge warning>Chegada fora da faixa</SupplyBadge>}
      {r.reversed && <SupplyBadge>Estornado</SupplyBadge>}
      {r.withoutOrder && <SupplyBadge warning>Sem pedido</SupplyBadge>}
    </div>
  );
}
export function ReceiptPage({ id }: { id: string }) {
  return (
    <StockPage title="Detalhes do recebimento">
      <Receipt id={id} />
    </StockPage>
  );
}
function Receipt({ id }: { id: string }) {
  const { stock, unitId, can } = useStock(),
    [action, setAction] = useState<"reversal" | "expiry" | "return" | null>(null),
    [result, setResult] = useState<string>();
  const data = useLoad(useCallback(() => stock.receipt(id), [stock, id]));
  const blocks = useLoad(
    useCallback(() => allPages((cursor) => stock.blocks({ unitId, active: "true", cursor })), [stock, unitId]),
  );
  const r = data.data;
  return (
    <>
      <LoadState state={data} />
      <Result>
        {result && (
          <>
            Pedido enviado para aprovação.{" "}
            <Link className="underline" href={`/estoque/aprovacoes#${result}`}>
              Ver aprovação
            </Link>
          </>
        )}
      </Result>
      {r && (
        <>
          <Section title={`Nota ${r.invoice.number}`}>
            <ReceiptBadges receipt={r} />
            <p>
              {r.supplier.name} · {r.invoice.total !== null && `${formatMoney(r.invoice.total)} · `}Emissão{" "}
              {dateLabel(r.invoice.issuedOn)}
            </p>
            <p className="break-all">Chave: {r.invoice.accessKey}</p>
            <p>
              Emitente: {r.invoice.issuerCnpj} · Destinatário: {r.invoice.recipientCnpj}
            </p>
            {r.arrivalTemperatureC !== null && (
              <p>Temperatura de chegada: {temperatureLabel(r.arrivalTemperatureC)} °C</p>
            )}
            <p>
              Recebido por <Stamp value={r.received} />
            </p>
            {r.withoutOrderReason && (
              <Notice>
                {r.withoutOrder ? "Sem pedido" : "Bonificação ou doação"}: {r.withoutOrderReason}
              </Notice>
            )}
            {r.branchReason && <Notice>Compra lançada na Filial: {r.branchReason}</Notice>}
            {r.xmlStored ? (
              <p>XML da nota guardado.</p>
            ) : (
              !r.reversed && (
                <>
                  <p>O XML desta nota ainda não foi guardado.</p>
                  {can("stock.receive") && r.unitId === unitId && (
                    <NfeXmlButton
                      label="Enviar o XML da nota"
                      onStored={(note) => {
                        if (note.accessKey !== r.invoice.accessKey)
                          return `O arquivo enviado é da nota ${note.number}, e não desta.`;
                        data.reload();
                      }}
                    />
                  )}
                </>
              )
            )}
            {r.pendingRequestId && (
              <Link className="underline" href={`/estoque/aprovacoes#${r.pendingRequestId}`}>
                Pedido aguardando aprovação
              </Link>
            )}
            <RecordControls
              label={`Nota ${r.invoice.number}`}
              variant="detail"
              {...receiptControls(r, can("stock.receive"), setAction)}
            />
            {can("stock.receive") && !r.reversed && !r.pendingRequestId && (
              <div className="flex flex-wrap gap-2">
                {r.items.length > 0 && (
                  <Button variant="outline" onClick={() => setAction("return")}>
                    Devolver ao fornecedor
                  </Button>
                )}
              </div>
            )}
          </Section>
          {r.items.map((i) => (
            <Section key={i.id} title={`${i.vaccineName} · ${i.productName}`}>
              <p>
                {i.quantity} {C.COMMERCIAL_UNIT_LABELS[i.commercialUnit]} · {doseLabel(i.doses)}
                {i.acquisitionCost !== null && i.unitCostPerDose !== null && (
                  <>
                    {" "}
                    · {formatMoney(i.acquisitionCost)} · {formatMoney(i.unitCostPerDose, 4)} por dose
                  </>
                )}
              </p>
              {i.isBonus && <SupplyBadge>Bonificação</SupplyBadge>}
              {i.orderNumber && <p>Pedido {i.orderNumber}</p>}
              {i.priceVariancePercent !== null && (
                <p>Variação de preço: {i.priceVariancePercent.toLocaleString("pt-BR")}%</p>
              )}
              {(i.priceVariancePercent ?? 0) > 5 && <Notice>Preço acima do pedido em mais de 5%</Notice>}
              <Table
                caption="Lotes do recebimento"
                labels={["Lote", "Validade", "Doses recebidas", "Entraram bloqueadas"]}
              >
                {i.lots.map((l) => (
                  <tr key={l.lot.id}>
                    <td>{l.lot.lotNumber}</td>
                    <td>{dateLabel(l.lot.expiresOn)}</td>
                    <td>{doseLabel(l.doses)}</td>
                    <td>{doseLabel(l.blockedDoses)}</td>
                  </tr>
                ))}
              </Table>
            </Section>
          ))}
          {r.consumables.length > 0 && (
            <Section title="Insumos da nota">
              <ul className="divide-y">
                {r.consumables.map((line) => (
                  <li key={line.id} className="min-w-0 space-y-1 py-3 [overflow-wrap:anywhere] first:pt-0 last:pb-0">
                    <p className="font-semibold">{line.consumable.name}</p>
                    <p>
                      Entraram {C.consumableQuantityText(line.accepted, line.consumable.unit)}
                      {line.unitsPerPackage > 1 &&
                        ` · Na nota: ${line.quantity} com ${C.consumableQuantityText(line.unitsPerPackage, line.consumable.unit)} em cada`}
                    </p>
                    {line.acquisitionCost !== null && (
                      <p>
                        {formatMoney(line.acquisitionCost)}
                        {line.unitCost !== null && ` · ${formatMoney(line.unitCost, 4)} cada`}
                      </p>
                    )}
                    {line.refused > 0 && (
                      <p>
                        Recusados na porta: {C.consumableQuantityText(line.refused, line.consumable.unit)}
                        {line.refusalReason && ` · ${C.STOCK_REFUSAL_REASON_LABELS[line.refusalReason]}`}
                        {line.refusalNote && ` · ${line.refusalNote}`}
                      </p>
                    )}
                    {(line.lotNumber || line.expiresOn) && (
                      <p className="text-sm text-muted-foreground">
                        {[
                          line.lotNumber && `Lote ${line.lotNumber}`,
                          line.expiresOn && `Validade ${dateLabel(line.expiresOn)}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    {line.isBonus && <SupplyBadge>Bonificação</SupplyBadge>}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section title="Recusas na porta">
            {r.refusals.length ? (
              r.refusals.map((v, i) => (
                <p key={i}>
                  {v.productName} · {v.quantity} {C.COMMERCIAL_UNIT_LABELS[v.commercialUnit]} ·{" "}
                  {C.STOCK_REFUSAL_REASON_LABELS[v.reason]} · {v.note}
                </p>
              ))
            ) : (
              <p>Nenhuma recusa registrada.</p>
            )}
          </Section>
        </>
      )}
      {action === "expiry" && r && (
        <ReceiptCorrection
          receipt={r}
          action="expiry"
          onClose={() => setAction(null)}
          onDone={(requestId) => {
            setResult(requestId);
            setAction(null);
            data.reload();
          }}
        />
      )}
      {action && action !== "expiry" && r && (
        <Modal
          title={action === "reversal" ? "Pedir estorno" : "Devolver ao fornecedor"}
          onClose={() => setAction(null)}
        >
          {action === "reversal" ? (
            <StockForm
              schema={C.StockReceiptReversalRequestSchema}
              defaults={{ reason: "" }}
              onSave={async (v) => {
                const request = await stock.requestReversal(id, v);
                setResult(request.id);
                setAction(null);
                data.reload();
              }}
            >
              <Notice>
                Será pedido um estorno com o motivo, aprovado por outra pessoa; o lançamento original fica no histórico.
                O estorno só é possível se os lotes ainda tiverem as doses recebidas, no disponível ou nos bloqueios
                deste recebimento. Doses já consumidas, perdidas ou comprometidas impedem o estorno.
                {r.consumables.length > 0 && ` ${consumablesReversal}`}
              </Notice>
              <Field name="reason" label="Motivo do estorno" type="textarea" />
            </StockForm>
          ) : (
            <StockForm
              schema={returnSchema}
              defaults={{
                unitId: r.unitId,
                supplierId: r.supplier.id,
                receiptId: r.id,
                returnInvoiceKey: "",
                reason: "",
                lines: [{ lotId: "", doses: 1, blockId: null }],
              }}
              onSave={async (v) => {
                const request = await stock.requestReturn(v);
                setResult(request.id);
                setAction(null);
                data.reload();
              }}
            >
              <Notice>Fornecedor: {r.supplier.name}. A devolução será lançada após aprovação de outra pessoa.</Notice>
              <ReturnLines lots={r.items.flatMap((i) => i.lots.map((v) => v.lot))} blocks={blocks.data ?? []} />
              <Field name="returnInvoiceKey" label="Chave da NF de devolução" format={C.normalizeNfeAccessKey} />
              <Field name="reason" label="Motivo da devolução" type="textarea" />
            </StockForm>
          )}
        </Modal>
      )}
    </>
  );
}
const consumablesReversal = "Os insumos da nota também saem do saldo, que precisa cobrir a quantidade recebida.";
function ReturnLines({ lots, blocks }: { lots: C.StockLotRef[]; blocks: C.StockBlock[] }) {
  const { control } = useFormContext(),
    lines = useWatch({ control, name: "lines" }) as { lotId: string }[],
    { fields, append, remove } = useFieldArray({ control, name: "lines" });
  return (
    <>
      {fields.map((f, i) => (
        <fieldset key={f.id} className="space-y-3 rounded-lg border p-4">
          <legend>Devolução {i + 1}</legend>
          <Field
            name={`lines.${i}.lotId`}
            label="Lote a devolver"
            options={Object.fromEntries(lots.map((l) => [l.id, l.lotNumber]))}
          />
          <Field name={`lines.${i}.doses`} label="Doses a devolver" type="number" />
          <Field
            name={`lines.${i}.blockId`}
            label="Bloqueio de origem (vazio = disponível)"
            options={Object.fromEntries(
              blocks
                .filter((b) => b.lot.id === lines[i]?.lotId)
                .map((b) => [
                  b.id,
                  `${b.lot.lotNumber} · ${C.STOCK_BLOCK_ORIGIN_LABELS[b.origin]} · ${doseLabel(b.dosesRemaining)}`,
                ]),
            )}
          />
          {fields.length > 1 && (
            <Button type="button" variant="ghost" onClick={() => remove(i)}>
              Remover devolução {i + 1}
            </Button>
          )}
        </fieldset>
      ))}
      <Button type="button" variant="outline" onClick={() => append({ lotId: "", doses: 1, blockId: null })}>
        Adicionar lote à devolução
      </Button>
    </>
  );
}

const returnSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || !("lines" in value) || !Array.isArray(value.lines)) return value;
  return { ...value, lines: value.lines.map((line) => ({ ...line, blockId: line.blockId || null })) };
}, C.StockSupplierReturnRequestSchema);
function SupplierReturn({ suppliers, onDone }: { suppliers: C.SupplierListItem[]; onDone: (id: string) => void }) {
  const { stock, unitId } = useStock();
  const data = useLoad(
    useCallback(
      async () => ({
        balances: await allPages((cursor) => stock.balances({ unitId, cursor })),
        blocks: await allPages((cursor) => stock.blocks({ unitId, active: "true", cursor })),
      }),
      [stock, unitId],
    ),
  );
  return (
    <>
      <LoadState state={data} />
      {data.data && (
        <StockForm
          schema={returnSchema}
          defaults={{
            unitId,
            supplierId: "",
            receiptId: null,
            returnInvoiceKey: "",
            reason: "",
            lines: [{ lotId: "", doses: 1, blockId: null }],
          }}
          onSave={async (v) => onDone((await stock.requestReturn(v)).id)}
        >
          <Notice>
            A devolução será lançada após aprovação de outra pessoa. Para vincular à entrada, abra o recebimento
            correspondente.
          </Notice>
          <Field
            name="supplierId"
            label="Fornecedor da devolução"
            options={Object.fromEntries(suppliers.map((s) => [s.id, s.tradeName ?? s.corporateName]))}
          />
          <ReturnLines lots={data.data.balances.map((b) => b.lot)} blocks={data.data.blocks} />
          <Field name="returnInvoiceKey" label="Chave da NF de devolução" format={C.normalizeNfeAccessKey} />
          <Field name="reason" label="Motivo da devolução" type="textarea" />
        </StockForm>
      )}
    </>
  );
}

function receiptControls(r: C.StockReceipt, allowed: boolean, open: (action: "expiry" | "reversal") => void) {
  const disabledReason = !allowed
    ? "Sem permissão para gerir recebimentos."
    : r.reversed
      ? "Este recebimento já foi estornado."
      : r.pendingRequestId
        ? "Há um pedido aguardando aprovação."
        : null;
  return {
    edit: {
      onSelect: () => open("expiry"),
      disabledReason:
        disabledReason ?? (r.items.length ? null : "Esta nota não tem lote de vacina para corrigir a validade."),
    },
    remove: { onSelect: () => open("reversal"), disabledReason },
  };
}
function ReceiptCorrection({
  receipt: r,
  action,
  onClose,
  onDone,
}: {
  receipt: C.StockReceipt;
  action: "expiry" | "reversal";
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const { stock } = useStock();
  return (
    <Modal title={action === "expiry" ? "Pedir correção de validade" : "Pedir estorno"} onClose={onClose}>
      {action === "expiry" ? (
        <StockForm
          schema={C.StockLotExpiryCorrectionRequestSchema.extend({ lotId: z.string().uuid() })}
          defaults={{ lotId: "", expiresOn: "", reason: "" }}
          onSave={async ({ lotId, ...input }) => onDone((await stock.requestExpiryCorrection(lotId, input)).id)}
        >
          <Notice>
            Outra pessoa com permissão de ajuste precisa aprovar a correção. O histórico permanece preservado.
          </Notice>
          <Field
            name="lotId"
            label="Lote a corrigir"
            options={Object.fromEntries(
              r.items.flatMap((i) => i.lots.map((l) => [l.lot.id, `${i.productName} · ${l.lot.lotNumber}`])),
            )}
          />
          <Field name="expiresOn" label="Validade correta" type="date" />
          <Field name="reason" label="Motivo" type="textarea" />
        </StockForm>
      ) : (
        <StockForm
          schema={C.StockReceiptReversalRequestSchema}
          defaults={{ reason: "" }}
          onSave={async (v) => onDone((await stock.requestReversal(r.id, v)).id)}
        >
          <Notice>
            Será pedido um estorno com o motivo, aprovado por outra pessoa; o lançamento original fica no histórico. O
            estorno só é possível se os lotes ainda tiverem as doses recebidas, no disponível ou nos bloqueios deste
            recebimento. Doses já consumidas, perdidas ou comprometidas impedem o estorno.
            {r.consumables.length > 0 && ` ${consumablesReversal}`}
          </Notice>
          <Field name="reason" label="Motivo do estorno" type="textarea" />
        </StockForm>
      )}
    </Modal>
  );
}
