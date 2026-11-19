"use client";
import { Filter } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState, useEffect } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  CommercePage,
  useCommerce,
  useCursor,
  useLoad,
  ListState,
  LoadState,
  Section,
  Table,
  Field,
  Modal,
  Result,
  Notice,
  optionsFor,
  Stamp,
  brazilianMoneySchema,
  formatMoney,
} from "@/features/sales/shared";
export function TransfersPage() {
  return (
    <CommercePage title="Transferências e depósitos" finance permission="finance.read">
      <Transfers />
    </CommercePage>
  );
}
function Transfers() {
  const { finance, canAt, session } = useCommerce();
  const [kind, setKind] = useState(""),
    [status, setStatus] = useState(""),
    [create, setCreate] = useState(false),
    [confirm, setConfirm] = useState<C.FinanceTransfer | null>(null),
    [result, setResult] = useState(""),
    [selfDifference, setSelfDifference] = useState(false);
  const list = useCursor(
    useCallback(
      (cursor) =>
        finance.transfers({
          cursor,
          kind: (kind as C.FinanceTransferKind) || undefined,
          status: (status as C.FinanceTransferStatus) || undefined,
        }),
      [finance, kind, status],
    ),
  );
  const accounts = useLoad(useCallback(() => finance.accounts({ status: "active" }), [finance]));
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Movimentação entre contas">
        <Notice>
          Banco e cofre do mesmo CNPJ, em contas diferentes. O depósito sai do cofre agora e fica em trânsito até a
          confirmação. O caixa se movimenta pela sessão.
        </Notice>
        {accounts.data?.items.some((a) => ["bank", "safe"].includes(a.kind) && canAt(a.unitId, "finance.write")) && (
          <Button onClick={() => setCreate(true)}>Nova transferência ou depósito</Button>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Filter
            label="Tipo de transferência"
            emptyLabel="Todas / todos"
            value={kind}
            onChange={setKind}
            options={C.FINANCE_TRANSFER_KIND_LABELS}
          />
          <Filter
            label="Situação"
            emptyLabel="Todas / todos"
            value={status}
            onChange={setStatus}
            options={{ in_transit: "Em trânsito", done: "Concluída" }}
          />
        </div>
        <Table
          caption="Transferências financeiras"
          labels={["Tipo / situação", "Origem → destino", "Enviado / recebido", "Registro", "Ações"]}
        >
          {list.items.map((t) => (
            <tr key={t.id} id={`transfer-${t.id}`}>
              <td>
                {C.FINANCE_TRANSFER_KIND_LABELS[t.kind]}
                <p>{t.status === "in_transit" ? "Em trânsito" : "Concluída"}</p>
              </td>
              <td>
                {t.from.name} → {t.to.name}
                <p>{t.note}</p>
                {t.receiveNote && <p>Confirmação: {t.receiveNote}</p>}
              </td>
              <td>
                {formatMoney(t.amount)} / {t.receivedAmount === null ? "—" : formatMoney(t.receivedAmount)}
              </td>
              <td>
                <Stamp value={t.recorded} />
                {t.received && (
                  <p>
                    Recebido: <Stamp value={t.received} />
                  </p>
                )}
              </td>
              <td>
                {canAt(accounts.data?.items.find((a) => a.id === t.to.id)?.unitId ?? null, "finance.write") &&
                  t.kind === "deposit" &&
                  t.status === "in_transit" && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setSelfDifference(false);
                        setConfirm(t);
                      }}
                    >
                      Confirmar depósito
                    </Button>
                  )}
                <Link className="block py-2 underline" href={`/financeiro/contas/${t.to.id}`}>
                  Ver extrato
                </Link>
              </td>
            </tr>
          ))}
        </Table>
        <ListState list={list} />
      </Section>
      {create && (
        <Modal title="Nova transferência ou depósito" onClose={() => setCreate(false)}>
          <LoadState state={accounts} />
          {accounts.data && (
            <TransferForm
              accounts={accounts.data.items}
              onDone={() => {
                setCreate(false);
                list.reload();
                accounts.reload();
                setResult("Movimentação registrada. Consulte a situação e o extrato.");
              }}
            />
          )}
        </Modal>
      )}
      {confirm && (
        <Modal title="Confirmar depósito" onClose={() => setConfirm(null)}>
          <div className={selfDifference ? "[&_button[type=submit]]:hidden" : undefined}>
            <CommerceForm
              schema={z
                .object({ receivedAmount: brazilianMoneySchema(), note: z.string() })
                .transform(contractInput(C.FinanceDepositConfirmRequestSchema))}
              defaults={{ receivedAmount: confirm.amount.replace(".", ","), note: "" }}
              label="Confirmar recebimento no banco"
              onSave={async (v) => {
                if (selfDifference) return;
                await finance.confirmDeposit(confirm.id, v);
                setConfirm(null);
                list.reload();
                accounts.reload();
                setResult("Depósito confirmado no extrato.");
              }}
            >
              <p>
                {confirm.from.name} → {confirm.to.name}
              </p>
              <p>Enviado: {formatMoney(confirm.amount)}</p>
              <DepositDifference
                transfer={confirm}
                own={confirm.recorded.userId === session.user.id}
                onChange={setSelfDifference}
              />
              <Field name="receivedAmount" label="Valor recebido" type="money" />
              <Field
                name="note"
                label="Nota da confirmação"
                type="textarea"
                help="Obrigatória se o valor recebido for diferente do enviado."
              />
            </CommerceForm>
          </div>
        </Modal>
      )}
    </>
  );
}
function DepositDifference({
  transfer,
  own,
  onChange,
}: {
  transfer: C.FinanceTransfer;
  own: boolean;
  onChange: (value: boolean) => void;
}) {
  const { control } = useFormContext();
  const value = useWatch({ control, name: "receivedAmount" });
  const parsed = brazilianMoneySchema().safeParse(value);
  const differs = parsed.success && C.moneyToCents(parsed.data) !== C.moneyToCents(transfer.amount);
  useEffect(() => onChange(own && differs), [own, differs, onChange]);
  return own ? (
    <Notice>
      Você registrou este depósito. Se o valor recebido for diferente do enviado, outra pessoa deverá confirmar.
      {differs && " A confirmação está indisponível para você com este valor."}
    </Notice>
  ) : null;
}
const schema = z
  .object({
    kind: C.FinanceTransferKindSchema,
    fromAccountId: z.string(),
    toAccountId: z.string(),
    amount: brazilianMoneySchema(),
    note: z.string(),
  })
  .transform(contractInput(C.FinanceTransferCreateRequestSchema));
function TransferForm({ accounts, onDone }: { accounts: C.FinanceAccount[]; onDone: () => void }) {
  const { finance } = useCommerce();
  return (
    <CommerceForm
      schema={schema}
      defaults={{ kind: "transfer", fromAccountId: "", toAccountId: "", amount: "0,00", note: "" }}
      label="Confirmar movimentação"
      onSave={async (v) => {
        await finance.createTransfer(v);
        onDone();
      }}
    >
      <Field name="kind" label="Tipo da movimentação" options={C.FINANCE_TRANSFER_KIND_LABELS} />
      <TransferAccounts accounts={accounts} />
      <Field name="amount" label="Valor a transferir" type="money" />
      <Field name="note" label="Nota" type="textarea" />
    </CommerceForm>
  );
}
function TransferAccounts({ accounts }: { accounts: C.FinanceAccount[] }) {
  const { control } = useFormContext();
  const kind = useWatch({ control, name: "kind" }),
    fromId = useWatch({ control, name: "fromAccountId" });
  const from = accounts.find((a) => a.id === fromId);
  const { canAt } = useCommerce();
  const allowed = accounts.filter(
    (a) => ["bank", "safe"].includes(a.kind) && a.status === "active" && canAt(a.unitId, "finance.write"),
  );
  return (
    <>
      <Field
        name="fromAccountId"
        label="Conta de origem"
        options={optionsFor(allowed.filter((a) => kind !== "deposit" || a.kind === "safe"))}
      />
      <Field
        name="toAccountId"
        label="Conta de destino"
        options={optionsFor(
          allowed.filter(
            (a) =>
              a.id !== fromId &&
              a.legalEntityId === from?.legalEntityId &&
              (kind !== "deposit" || a.kind === "bank") &&
              !(kind === "transfer" && from?.kind === "safe" && a.kind === "bank"),
          ),
        )}
      />
    </>
  );
}
