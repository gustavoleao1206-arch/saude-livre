"use client";
import { Filter } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useCursor,
  useLoad,
  ListState,
  LoadState,
  Section,
  Table,
  Notice,
  dateLabel,
  formatMoney,
} from "@/features/sales/shared";
import { AccountActions } from "./accounts";
import { SignedMoney } from "./shared";
import { AccountsWorkspace } from "./workspace/accounts";
import { FinanceSwitch } from "./workspace/frame";
export function StatementPage({ id }: { id: string }) {
  return (
    <FinanceSwitch
      next={<AccountsWorkspace initial={id} />}
      classic={
        <CommercePage title="Extrato da conta" finance permission="finance.read">
          <Statement id={id} />
        </CommercePage>
      }
    />
  );
}
function Statement({ id }: { id: string }) {
  const { finance } = useCommerce();
  const [from, setFrom] = useState(""),
    [to, setTo] = useState("");
  const account = useLoad(
    useCallback(async () => {
      const [details, statement] = await Promise.all([
        finance.account(id).catch((error: unknown) => {
          // S11 allows the statement even when the 4a account-details endpoint hides a network bank.
          if (error instanceof ProblemError && error.code === "resource.not_found") return null;
          throw error;
        }),
        finance.statement(id, { limit: 1 }),
      ]);
      return {
        details,
        name: details?.name ?? "Movimentos da conta",
        kind: details?.kind ?? "bank",
        balance: details?.kind === "cash_register" && details.balance === null ? null : statement.balance,
      };
    }, [finance, id]),
  );
  const list = useCursor(
    useCallback(
      (cursor) => finance.statement(id, { from: from || undefined, to: to || undefined, cursor }),
      [finance, id, from, to],
    ),
  );
  return (
    <>
      <LoadState state={account} />
      {account.error instanceof ProblemError && account.error.code === "cash.session_active" && (
        <Notice>
          O extrato do caixa fica indisponível durante a sessão aberta, a recontagem ou enquanto uma sessão sua não
          estiver fechada. Conclua a conferência para consultar os movimentos.
        </Notice>
      )}
      <Section title={account.data?.name ?? "Movimentos da conta"}>
        {account.data?.details && (
          <AccountActions
            variant="detail"
            account={account.data.details}
            onDone={() => {
              account.reload();
              list.reload();
            }}
          />
        )}
        {account.data && (
          <>
            <p className="text-lg font-semibold">
              Saldo atual: {account.data.balance === null ? "—" : formatMoney(account.data.balance)}
            </p>
            {account.data.balance === null && (
              <Notice>
                {account.data.kind === "bank"
                  ? "O saldo total desta conta é da rede. Você vê somente os movimentos das unidades em que tem acesso."
                  : "Saldo indisponível durante a sessão de caixa em uso."}
              </Notice>
            )}
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Filter label="Movimentos de" value={from} onChange={setFrom} type="date" />
          <Filter label="Movimentos até" value={to} onChange={setTo} type="date" />
        </div>
        <Table
          caption="Extrato financeiro"
          labels={["Data", "Tipo", "Descrição", "Unidade", "Valor com sinal", "Origem"]}
        >
          {list.items.map((m) => (
            <tr key={m.id}>
              <td>{dateLabel(m.businessDate)}</td>
              <td>{C.FINANCE_MOVEMENT_KIND_LABELS[m.kind]}</td>
              <td>{m.description}</td>
              <td>{m.unitName ?? "Rede"}</td>
              <td>
                <SignedMoney value={m.amount} />
              </td>
              <td>
                {m.settlementBatchId ? (
                  <Link className="underline" href={`/financeiro/baixas/${m.settlementBatchId}`}>
                    Ver lote e estornos
                  </Link>
                ) : m.transferId ? (
                  <Link className="underline" href={`/financeiro/transferencias#transfer-${m.transferId}`}>
                    Ver transferência
                  </Link>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </Table>
        <ListState list={list} />
      </Section>
    </>
  );
}
