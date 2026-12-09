"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { dateLabel, dateTime, Field, Modal, selectClass, SupplyPage, useLoad } from "../shared";
import { formatMoney } from "../money";
import { quoteCsv } from "../quotes-data";
import { QuoteForm, ResourceState, ScrollTable, useQuotes, number } from "./common";
import { ResponseForm } from "./response";
import { QuoteComparison } from "./comparison";

export function QuoteDetailPage({ id }: { id: string }) {
  return (
    <SupplyPage title="Detalhes da cotação" permission="purchases.write">
      <QuoteDetail id={id} />
    </SupplyPage>
  );
}
function QuoteDetail({ id }: { id: string }) {
  const api = useQuotes();
  const state = useLoad(useCallback(() => api.get(id), [api, id]));
  const [notice, setNotice] = useState("");
  return (
    <>
      <ResourceState state={state} />
      <p role="status">{notice}</p>
      {state.data && !state.loading && !state.error && (
        <QuoteView
          key={state.data.version}
          quote={state.data}
          changed={state.reload}
          onConflict={() => {
            setNotice(
              "A cotação foi alterada por outra pessoa ou já foi fechada. Recarregamos os dados; confira antes de confirmar novamente.",
            );
            state.reload();
          }}
        />
      )}
    </>
  );
}
function QuoteView({
  quote,
  changed,
  onConflict,
}: {
  quote: C.PurchaseQuote;
  changed: () => void;
  onConflict: () => void;
}) {
  const api = useQuotes();
  const session = useSession();
  const [response, setResponse] = useState<C.PurchaseQuoteSupplier | null>(null);
  const [cancel, setCancel] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const canWrite = quote.status === "open" && session.permissions.includes("purchases.write");
  const complete = quote.suppliers.find(
    (s) => s.supplierId === quote.comparison.cheapestCompleteSupplierId && !s.expired,
  );
  const selections = quote.items.flatMap((i) =>
    selection[i.id] ? [{ itemId: i.id, supplierId: selection[i.id]! }] : [],
  );
  const chosenSuppliers = quote.suppliers.filter((s) => selections.some((i) => i.supplierId === s.supplierId));
  async function mutate(action: () => Promise<unknown>) {
    try {
      await action();
      changed();
    } catch (e) {
      if (e instanceof ProblemError && (e.code === "resource.version_conflict" || e.code === "purchase_quote.closed"))
        onConflict();
      throw e;
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([quoteCsv(quote)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cotacao-${quote.number}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const timeZone = session.units.find((u) => u.id === quote.unitId)?.timezone ?? "America/Sao_Paulo";
  const stamp = (s: C.PersonStamp) => `${s.name} · ${dateTime(s.at, timeZone)}`;
  return (
    <>
      <div className="quote-screen min-w-0 space-y-6">
        <Link className="text-link underline" href="/compras/cotacoes">
          Voltar às cotações
        </Link>
        <section className="surface space-y-2 p-4">
          <h2 className="text-xl font-semibold">
            Cotação #{quote.number} · {quote.title ?? "Sem título"}
          </h2>
          <p>
            {quote.unitName} · {C.PURCHASE_QUOTE_STATUS_LABELS[quote.status]}
          </p>
          <p>Criada por {stamp(quote.created)}</p>
          <p>Responder até: {dateLabel(quote.respondBy)}</p>
          {quote.notes && <p className="whitespace-pre-wrap break-words">{quote.notes}</p>}
          {quote.ordered && <p>Pedidos gerados por {stamp(quote.ordered)}</p>}
          {quote.cancelled && (
            <p>
              Cancelada por {stamp(quote.cancelled)} · Motivo: {quote.cancelled.reason}
            </p>
          )}
        </section>
        <section className="space-y-3" aria-label="Exportar cotação">
          <p>O envio aos fornecedores é feito por você (e-mail ou WhatsApp): o sistema não envia.</p>
          <div className="flex flex-wrap gap-3">
            <Button className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline" onClick={download}>
              Baixar planilha (CSV)
            </Button>
            <Button
              className="h-auto min-h-11 max-w-full whitespace-normal"
              variant="outline"
              onClick={() => window.print()}
            >
              Imprimir
            </Button>
          </div>
        </section>
        <section className="grid min-w-0 gap-4 md:grid-cols-2" aria-label="Fornecedores">
          {quote.suppliers.map((s) => (
            <article key={s.supplierId} className="surface min-w-0 space-y-2 break-words p-4">
              <h3 className="font-semibold">{s.supplierName}</h3>
              <p>
                {C.PURCHASE_QUOTE_RESPONSE_STATUS_LABELS[s.status]}
                {s.expired && <strong> · Vencida</strong>}
              </p>
              <p>E-mail: {s.contactEmail ?? "Não informado"}</p>
              <p>Telefone: {s.contactPhone ?? "Não informado"}</p>
              <p>Validade: {dateLabel(s.validUntil)}</p>
              <p>Frete: {formatMoney(s.freight)}</p>
              <p>Prazo de entrega: {s.leadTimeDays === null ? "Não informado" : `${number(s.leadTimeDays)} dias`}</p>
              <p>Condição de pagamento: {s.paymentTerms ?? "Não informada"}</p>
              {s.notes && <p className="whitespace-pre-wrap">{s.notes}</p>}
              {canWrite && (
                <Button
                  className="h-auto min-h-11 max-w-full whitespace-normal"
                  variant="outline"
                  aria-label={`Registrar proposta de ${s.supplierName}`}
                  onClick={() => setResponse(s)}
                >
                  Registrar proposta<span className="sr-only"> de {s.supplierName}</span>
                </Button>
              )}
            </article>
          ))}
        </section>
        <QuoteComparison quote={quote} />
        {canWrite && (
          <section className="surface space-y-4 p-4" aria-label="Escolher fornecedores">
            <h2 className="text-xl font-semibold">Escolher e gerar os pedidos</h2>
            <p>Os atalhos só preenchem a escolha. Revise cada item antes de confirmar.</p>
            <div className="flex flex-wrap gap-3">
              <Button
                className="h-auto min-h-11 max-w-full whitespace-normal"
                variant="outline"
                onClick={() =>
                  setSelection(
                    Object.fromEntries(
                      quote.items.flatMap((i) => {
                        const id = i.bestSupplierIds.find((id) =>
                          quote.suppliers.some(
                            (s) =>
                              s.supplierId === id &&
                              s.status === "responded" &&
                              !s.expired &&
                              s.prices.some((p) => p.itemId === i.id),
                          ),
                        );
                        return id ? [[i.id, id]] : [];
                      }),
                    ),
                  )
                }
              >
                Menor preço de cada item
              </Button>
              {complete && (
                <Button
                  className="h-auto min-h-11 max-w-full whitespace-normal"
                  variant="outline"
                  onClick={() => setSelection(Object.fromEntries(quote.items.map((i) => [i.id, complete.supplierId])))}
                >
                  Tudo com {complete.supplierName}
                </Button>
              )}
            </div>
            {quote.items.map((i) => (
              <label className="grid gap-2" key={i.id}>
                Fornecedor para {i.tradeName}
                <select
                  className={selectClass}
                  value={selection[i.id] ?? ""}
                  onChange={(e) => setSelection((prev) => ({ ...prev, [i.id]: e.target.value }))}
                >
                  <option value="">Não incluir este item</option>
                  {quote.suppliers
                    .filter((s) => s.status === "responded" && !s.expired && s.prices.some((p) => p.itemId === i.id))
                    .map((s) => (
                      <option value={s.supplierId} key={s.supplierId}>
                        {s.supplierName}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <Button
              className="h-auto min-h-11 max-w-full whitespace-normal"
              disabled={!selections.length}
              onClick={() => setConfirm(true)}
            >
              Gerar rascunhos dos pedidos
            </Button>
          </section>
        )}
        {!!quote.orders.length && (
          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Pedidos gerados</h2>
            {quote.orders.map((o) => (
              <p key={o.id}>
                <Link className="text-link underline" href={`/compras/${o.id}`}>
                  Pedido #{o.number}
                </Link>{" "}
                · {quote.suppliers.find((s) => s.supplierId === o.supplierId)?.supplierName} · {formatMoney(o.total)} ·{" "}
                {C.PURCHASE_ORDER_STATUS_LABELS[o.status as C.PurchaseOrderStatus] ?? o.status}
              </p>
            ))}
          </section>
        )}
        {canWrite && (
          <Button
            className="h-auto min-h-11 max-w-full whitespace-normal"
            variant="outline"
            onClick={() => setCancel(true)}
          >
            Cancelar cotação
          </Button>
        )}
      </div>
      <article className="quote-print hidden space-y-4">
        <h1>
          Cotação #{quote.number} · {quote.title}
        </h1>
        <p>
          {quote.unitName} · Responder até: {dateLabel(quote.respondBy)}
        </p>
        {quote.notes && <p>{quote.notes}</p>}
        <ScrollTable
          caption="Pedido de cotação"
          headings={["Apresentação", "Fabricante", "Doses por embalagem", "Embalagens", "Doses"]}
        >
          <tbody>
            {quote.items.map((i) => (
              <tr key={i.id}>
                <th scope="row">{i.tradeName}</th>
                <td>{i.manufacturer}</td>
                <td>{number(i.dosesPerPack)}</td>
                <td>{number(i.packs)}</td>
                <td>{number(i.doses)}</td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      </article>
      {response && canWrite && (
        <Modal title={`Registrar proposta — ${response.supplierName}`} onClose={() => setResponse(null)}>
          <ResponseForm
            quote={quote}
            supplier={response}
            onSave={(v) => mutate(() => api.registerResponse(quote.id, response.supplierId, v))}
          />
        </Modal>
      )}
      {cancel && canWrite && (
        <Modal title="Cancelar cotação" onClose={() => setCancel(false)}>
          <QuoteForm
            schema={C.PurchaseQuoteCancelRequestSchema}
            defaults={{ version: quote.version, reason: "" }}
            label="Confirmar cancelamento"
            onSave={(v) => mutate(() => api.cancel(quote.id, v))}
          >
            <Field name="reason" label="Motivo do cancelamento" type="textarea" />
          </QuoteForm>
        </Modal>
      )}
      {confirm && canWrite && (
        <Modal title="Confirmar geração dos rascunhos" onClose={() => setConfirm(false)}>
          <QuoteForm
            schema={C.PurchaseQuoteOrderRequestSchema}
            defaults={{ version: quote.version, selections }}
            label="Confirmar e gerar rascunhos"
            onSave={(v) => mutate(() => api.placeOrders(quote.id, v))}
          >
            <p>
              {chosenSuppliers.length === 1
                ? "Será criado 1 pedido"
                : `Serão criados ${number(chosenSuppliers.length)} pedidos`}{" "}
              para: {chosenSuppliers.map((s) => s.supplierName).join(", ")}.
            </p>
            <p>
              {number(selections.length)} de {number(quote.items.length)}{" "}
              {quote.items.length === 1 ? "item selecionado" : "itens selecionados"}.
            </p>
            <p>
              Os pedidos seguem a alçada de aprovação de sempre e nada é enviado ao fornecedor. Pedidos não são estoque
              físico disponível.
            </p>
          </QuoteForm>
        </Modal>
      )}
    </>
  );
}
