"use client";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { StockPage, useStock, useLoad, Section, Table, Stamp, Result } from "../shared";
import { PendingLoadState } from "./states";
import { useStockLocation } from "../center/url";
import { originFilters, useApprovalLink, integer, PendingSummary } from "./common";
import { PendingCompletion } from "./completion";
export function PendingItemPage({ id }: { id: string }) {
  return (
    <StockPage title="Cadastro pendente">
      <PendingDetail key={id} id={id} />
    </StockPage>
  );
}
function PendingDetail({ id }: { id: string }) {
  const { stock } = useStock();
  const filters = originFilters(useStockLocation().params);
  const data = useLoad(useCallback(() => stock.pendingItem(id), [stock, id]));
  const [submitted, setSubmitted] = useState<Pick<C.StockRequest, "id" | "unitId" | "canDecide">>();
  const item = data.data;
  const approvalHref = useApprovalLink(item?.unitId ?? submitted?.unitId);
  return (
    <>
      <Link
        className="inline-flex items-center gap-2 text-sm font-medium text-link hover:underline"
        href={`/estoque/cadastro-pendente${filters}`}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Voltar aos cadastros pendentes
      </Link>
      <Result focusKey={submitted}>
        {submitted && (
          <>
            {submitted.canDecide
              ? "Pedido enviado para aprovação na implantação."
              : "Pedido enviado para aprovação de outra pessoa."}{" "}
            <Link className="underline" href={approvalHref(submitted.id)}>
              Ver aprovação
            </Link>
          </>
        )}
      </Result>
      <PendingLoadState state={data} />
      {item && !data.loading && !data.error && (
        <>
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(16rem,0.42fr)_minmax(0,1fr)] xl:gap-5">
            <PendingSummary item={item} />
            <Section title="Distribuir doses por lote">
              <PendingCompletion
                onReload={data.reload}
                item={submitted ? { ...item, pendingRequestId: submitted.id } : item}
                onDone={(request) => {
                  setSubmitted({ id: request.id, unitId: request.unitId, canDecide: request.canDecide });
                  data.reload();
                }}
              />
            </Section>
          </div>
          <Section title="Razão do cadastro pendente">
            <div className="min-w-0 max-md:[&_thead]:sr-only max-md:[&_table]:table-fixed max-md:[&_tbody_tr]:grid max-md:[&_tbody_tr]:gap-1 max-md:[&_tbody_tr]:border-b max-md:[&_tbody_tr]:py-3 max-md:[&_tbody_td]:border-0! max-md:[&_tbody_td]:p-0! max-md:[&_tbody_td]:break-words">
              <Table
                caption="Movimentos do cadastro pendente, do mais antigo ao mais novo"
                labels={["Data e quem registrou", "Tipo", "Doses", "Lote real", "Origem"]}
              >
                {[...item.movements]
                  .sort((a, b) => a.recorded.at.localeCompare(b.recorded.at))
                  .map((movement) => (
                    <tr key={movement.id}>
                      <td>
                        <Stamp value={movement.recorded} />
                      </td>
                      <td className="font-medium">{C.STOCK_PENDING_MOVEMENT_KIND_LABELS[movement.kind]}</td>
                      <td>
                        <span aria-hidden="true" className="text-muted-foreground md:hidden">
                          Doses ·{" "}
                        </span>
                        {movement.dosesDelta > 0 ? "+" : ""}
                        {integer(movement.dosesDelta)}
                      </td>
                      <td>
                        <span aria-hidden="true" className="text-muted-foreground md:hidden">
                          Lote real ·{" "}
                        </span>
                        {movement.lot ? `${movement.lot.product.tradeName} · ${movement.lot.lotNumber}` : "—"}
                      </td>
                      <td className="space-y-2">
                        {movement.requestId && (
                          <Link className="block underline" href={approvalHref(movement.requestId)}>
                            Ver aprovação
                          </Link>
                        )}
                        {movement.inventoryId && (
                          <Link className="block underline" href={`/estoque/inventarios/${movement.inventoryId}`}>
                            Ver inventário
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
              </Table>
            </div>
          </Section>
        </>
      )}
    </>
  );
}
