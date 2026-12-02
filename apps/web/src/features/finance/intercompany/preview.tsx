"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ds/empty-state";
import {
  Section,
  Notice,
  useLoad,
  SupplyError,
  Modal,
  CommerceForm,
  Field,
  formatMoney,
  Result,
} from "@/features/sales/shared";
import { Filter, ResponsiveFinanceTable } from "@/features/finance/shared";
import { Entity, LoadingRows, monthLabel, previousMonth, useIntercompany } from "./shared";

export function PairTable({ pairs }: { pairs: C.IntercompanyPair[] }) {
  return (
    <ResponsiveFinanceTable
      caption="Saldo por par de CNPJs"
      labels={[
        "Credor · quem recebe",
        "Devedor · quem paga",
        "Devedor deve ao credor",
        "Credor deve ao devedor",
        "Saldo líquido",
        "Linhas",
      ]}
    >
      {pairs.map((pair) => (
        <tr key={`${pair.creditor.legalEntityId}:${pair.debtor.legalEntityId}`}>
          <td>
            <Entity value={pair.creditor} />
          </td>
          <td>
            <Entity value={pair.debtor} />
          </td>
          <td>{formatMoney(pair.creditAmount)}</td>
          <td>{formatMoney(pair.debitAmount)}</td>
          <td className="font-semibold">
            {formatMoney(pair.netAmount)}
            {pair.netAmount === "0.00" && <p className="font-normal">Não gera títulos</p>}
          </td>
          <td>{pair.entries}</td>
        </tr>
      ))}
    </ResponsiveFinanceTable>
  );
}
export function Preview() {
  const { data, session, today } = useIntercompany();
  const [month, setMonth] = useState(previousMonth(today));
  const [closing, setClosing] = useState(false);
  const [result, setResult] = useState("");
  const validMonth = C.CompetenceSchema.safeParse(month).success;
  const state = useLoad(useCallback(async () => (validMonth ? data.balance(month) : null), [data, month, validMonth]));
  const settings = useLoad(useCallback(() => data.settings(), [data]));
  const balance = state.data;
  const schema = C.IntercompanyClosingCreateSchema.refine((value) => value.dueOn >= today, {
    path: ["dueOn"],
    message: "O vencimento deve ser hoje ou depois.",
  });
  return (
    <Section title="Prévia do mês">
      <Filter label="Mês da prévia" value={month} onChange={setMonth} type="month" />
      {!validMonth && <p role="alert">Selecione um mês válido.</p>}
      <SupplyError error={settings.error} reload={settings.reload} />
      {settings.loading && <LoadingRows />}
      {settings.data && (
        <Notice>
          <p>
            {settings.data.crossEntityEnabled
              ? "Doses e transferências entre CNPJs estão ligadas na rede."
              : "Doses e transferências entre CNPJs estão desligadas na rede."}
          </p>
          <p>Taxa por dose: {formatMoney(settings.data.feePerDose)}.</p>
        </Notice>
      )}
      <p>
        Inclui as linhas em aberto até {validMonth ? monthLabel(month) : "o mês selecionado"}, inclusive as de meses
        anteriores.
      </p>
      <SupplyError error={state.error} reload={state.reload} />
      {state.loading && <LoadingRows />}
      <Result>{result}</Result>
      {!state.loading && !state.error && balance && (
        <>
          {balance.pairs.length ? (
            <PairTable pairs={balance.pairs} />
          ) : (
            <EmptyState
              title="Nenhum repasse neste mês."
              description="Quando houver movimentos entre CNPJs, os saldos aparecerão aqui."
            />
          )}
          {!balance.closable && (
            <Notice>
              {balance.closing
                ? `Mês já fechado no acerto nº ${balance.closing.number}.`
                : !balance.monthEnded
                  ? `O mês ainda não terminou em todas as unidades. O fechamento pode ser feito a partir de ${C.firstDayAfter(month).split("-").reverse().join("/")}, após o encerramento em todos os fusos.`
                  : "Não há linhas em aberto para fechar."}
            </Notice>
          )}
          {balance.closable && session.networkPermissions.includes("finance.intercompany.close") && (
            <Button onClick={() => setClosing(true)}>Fechar o mês</Button>
          )}
          {closing && balance.closable && session.networkPermissions.includes("finance.intercompany.close") && (
            <Modal
              title={`Fechar ${monthLabel(month)}`}
              description="Gera um título a pagar no CNPJ devedor e um a receber no credor, por par."
              onClose={() => setClosing(false)}
            >
              <CommerceForm
                schema={schema}
                defaults={{ competence: month, dueOn: today, note: "" }}
                label="Confirmar fechamento"
                onSave={async (input) => {
                  const saved = await data.close(input);
                  setClosing(false);
                  setResult(`Fechamento nº ${saved.number} concluído.`);
                  state.reload();
                  // The other tabs remount when selected and read the updated ledger.
                }}
              >
                <Field name="dueOn" label="Vencimento" type="date" required help="Hoje ou uma data futura." />
                <Field name="note" label="Observação" type="textarea" />
                <Notice>
                  Saldo zero não gera títulos. O título a pagar passa pela conferência e aprovação de outra pessoa.
                </Notice>
              </CommerceForm>
            </Modal>
          )}
        </>
      )}
    </Section>
  );
}
