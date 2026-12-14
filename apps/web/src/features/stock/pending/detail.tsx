"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { StockPage, useStock, useLoad, Section, Table, Stamp, Result } from "../shared";
import { PendingLoadState } from "./states";
import { approvalHref, integer, PendingSummary } from "./common";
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
  const data = useLoad(useCallback(() => stock.pendingItem(id), [stock, id]));
  const [submitted, setSubmitted] = useState<string>();
  const item = data.data;
  return (
    <>
      <Link className="underline" href="/estoque/cadastro-pendente">
        Voltar aos cadastros pendentes
      </Link>
      <Result focusKey={submitted}>
        {submitted && (
          <>
            Pedido enviado para aprovação de outra pessoa.{" "}
            <Link className="underline" href={approvalHref(submitted)}>
              Ver aprovação
            </Link>
          </>
        )}
      </Result>
      <PendingLoadState state={data} />
      {item && !data.loading && !data.error && (
        <>
          <Section title="Dados do registro">
            <PendingSummary item={item} />
          </Section>
          <Section title="Razão do cadastro pendente">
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
                    <td>{C.STOCK_PENDING_MOVEMENT_KIND_LABELS[movement.kind]}</td>
                    <td>
                      {movement.dosesDelta > 0 ? "+" : ""}
                      {integer(movement.dosesDelta)}
                    </td>
                    <td>{movement.lot ? `${movement.lot.product.tradeName} · ${movement.lot.lotNumber}` : "—"}</td>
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
          </Section>
          <Section title="Completar o cadastro">
            <PendingCompletion
              item={submitted ? { ...item, pendingRequestId: submitted } : item}
              onDone={(request) => {
                setSubmitted(request.id);
                data.reload();
              }}
            />
          </Section>
        </>
      )}
    </>
  );
}
