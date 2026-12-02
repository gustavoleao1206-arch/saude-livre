"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RecordActions } from "@/components/ds/record-actions";
import {
  Section,
  useCursor,
  useLoad,
  SupplyError,
  Modal,
  CommerceForm,
  Field,
  Notice,
  Result,
} from "@/features/sales/shared";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { formatDate, formatDateTimeIn } from "@/lib/format";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { CursorState, LoadingRows, linkClass, monthLabel, useIntercompany } from "./shared";
import { PairTable } from "./preview";

export function Closings() {
  const { data } = useIntercompany();
  const list = useCursor(useCallback((cursor?: string) => data.closings({ cursor, limit: 20 }), [data]));
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <Section title="Fechamentos">
        {!!list.items.length && (
          <ResponsiveFinanceTable
            caption="Fechamentos mensais"
            labels={["Número", "Mês", "Situação", "Vencimento", "Quem fechou", "Detalhe"]}
          >
            {list.items.map((closing) => (
              <tr key={closing.id}>
                <td>Nº {closing.number}</td>
                <td>{monthLabel(closing.competence)}</td>
                <td>
                  <Badge variant="secondary">{C.INTERCOMPANY_CLOSING_STATUS_LABELS[closing.status]}</Badge>
                </td>
                <td>{formatDate(closing.dueOn)}</td>
                <td>{closing.closed.userId ? `Usuário ${closing.closed.userId}` : "Sistema"}</td>
                <td>
                  <Button
                    variant="outline"
                    aria-expanded={selected === closing.id}
                    onClick={() => setSelected(selected === closing.id ? null : closing.id)}
                  >
                    Ver fechamento nº {closing.number}
                  </Button>
                </td>
              </tr>
            ))}
          </ResponsiveFinanceTable>
        )}
        <CursorState list={list} empty="Nenhum fechamento ainda." />
      </Section>
      {selected && <ClosingDetail key={selected} id={selected} onChanged={list.reload} />}
    </div>
  );
}
function ClosingDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { data, timezone } = useIntercompany();
  const state = useLoad(useCallback(() => data.closing(id), [data, id]));
  const [reversing, setReversing] = useState(false);
  const [result, setResult] = useState("");
  const closing = state.data;
  return (
    <Section title={closing ? `Fechamento nº ${closing.number}` : "Detalhe do fechamento"}>
      <SupplyError error={state.error} reload={state.reload} />
      {state.loading && <LoadingRows />}
      <Result>{result}</Result>
      {!state.loading && !state.error && closing && (
        <>
          <p>
            {monthLabel(closing.competence)} · {C.INTERCOMPANY_CLOSING_STATUS_LABELS[closing.status]} · Vencimento{" "}
            {formatDate(closing.dueOn)}
          </p>
          <p>
            Fechado em {formatDateTimeIn(closing.closed.at, timezone)} · {closing.entries} linhas.
          </p>
          {closing.note && <p className="whitespace-pre-wrap break-words">Observação: {closing.note}</p>}
          {closing.reversed && (
            <p className="whitespace-pre-wrap break-words">
              Estornado em {formatDateTimeIn(closing.reversed.at, timezone)}. Motivo: {closing.reversed.reason}
            </p>
          )}
          <PairTable pairs={closing.pairs} />
          {closing.pairs.map((pair) => (
            <div className="rounded-lg border p-4" key={`${pair.creditor.legalEntityId}:${pair.debtor.legalEntityId}`}>
              <h3 className="font-semibold">
                Títulos: {pair.debtor.name} → {pair.creditor.name}
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p>A receber · {pair.creditorUnit.name}</p>
                  {pair.receivableTitleId ? (
                    <Link href={`/financeiro/titulos/${pair.receivableTitleId}`} className={linkClass}>
                      Ver título a receber
                    </Link>
                  ) : (
                    <p>Saldo zero: sem título a receber.</p>
                  )}
                </div>
                <div>
                  <p>A pagar · {pair.debtorUnit.name}</p>
                  {pair.payableTitleId ? (
                    <Link href={`/financeiro/titulos/${pair.payableTitleId}`} className={linkClass}>
                      Ver título a pagar
                    </Link>
                  ) : (
                    <p>Saldo zero: sem título a pagar.</p>
                  )}
                </div>
              </div>
            </div>
          ))}
          <RecordActions
            variant="detail"
            label={`Fechamento nº ${closing.number}`}
            items={
              closing.can.reverse
                ? [{ key: "reverse", label: "Estornar", tone: "danger", onSelect: () => setReversing(true) }]
                : []
            }
          />
          {reversing && closing.can.reverse && (
            <Modal
              title={`Estornar fechamento nº ${closing.number}`}
              description="Cancela os dois títulos de cada par, e as linhas voltam para o próximo fechamento."
              onClose={() => setReversing(false)}
            >
              <CommerceForm
                schema={C.IntercompanyClosingReverseSchema}
                defaults={{ version: closing.version, reason: "" }}
                label="Confirmar estorno"
                onSave={async (input) => {
                  try {
                    await data.reverse(closing.id, input);
                    setReversing(false);
                    setResult(
                      `Fechamento nº ${closing.number} estornado. As linhas estão em aberto para o próximo fechamento.`,
                    );
                    state.reload();
                    onChanged();
                  } catch (error) {
                    if (error instanceof ProblemError && error.code === "resource.version_conflict") {
                      setReversing(false);
                      setResult(`${problemMessage(error)} Dados recarregados; confira antes de tentar novamente.`);
                      state.reload();
                      onChanged();
                    }
                    throw error;
                  }
                }}
              >
                <Field name="reason" label="Motivo do estorno" type="textarea" required help="De 3 a 500 caracteres." />
                <Notice>O estorno só é permitido sem baixa nos títulos e por outra pessoa.</Notice>
              </CommerceForm>
            </Modal>
          )}
        </>
      )}
    </Section>
  );
}
