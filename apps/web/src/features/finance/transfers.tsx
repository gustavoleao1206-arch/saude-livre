"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Badge } from "@/components/ui/badge";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { Filter, unitToday } from "@/features/finance/shared";
import { FinanceSwitch } from "./workspace/frame";
import { TransfersWorkspace } from "./workspace/transfers";
import { formatDate } from "@/lib/format";
import Link from "next/link";
import { useCallback, useState, useRef } from "react";
import { FormProvider, useForm, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemFieldErrors } from "@/lib/api/problem";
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
  Check,
  SupplyError,
  optionsFor,
  Stamp,
  brazilianMoneySchema,
  formatMoney,
  dateTime,
} from "@/features/sales/shared";
export function TransfersPage() {
  return (
    <FinanceSwitch
      next={<TransfersWorkspace />}
      classic={
        <CommercePage title="Transferências e depósitos" finance permission="finance.read">
          <Transfers />
        </CommercePage>
      }
    />
  );
}
/** Por que a pessoa não pode estornar esta transferência; nulo, pode. A API confere tudo de novo. */
export function useTransferLock(accounts: readonly C.FinanceAccount[] | undefined) {
  const { canAt, session } = useCommerce();
  return (t: C.FinanceTransfer) => {
    if (t.status === "reversed") return "Transferência já estornada.";
    if (t.recorded.userId === session.user.id || t.received?.userId === session.user.id)
      return "Quem registrou ou confirmou não estorna: peça a outra pessoa.";
    if (
      ![t.from, t.to].every((ref) => {
        const account = accounts?.find((a) => a.id === ref.id);
        return account && canAt(account.unitId, "finance.approve");
      })
    )
      return "Sem permissão para estornar transferências.";
    if (!(t.status === "done" || (t.kind === "deposit" && t.status === "in_transit")))
      return "A situação da transferência não permite estorno.";
    return null;
  };
}
export function ReverseTransferDialog({
  transfer,
  onClose,
  onDone,
  onSettled,
}: {
  transfer: C.FinanceTransfer;
  onClose: () => void;
  onDone: () => void;
  /** Depois da resposta, certa ou recusada: a lista pode ter mudado. */
  onSettled: () => void;
}) {
  const { finance } = useCommerce();
  return (
    <DeleteDialog
      effect="reverse"
      recordName="esta transferência"
      title="Excluir esta transferência?"
      description={`Será lançado um estorno com o motivo, e os valores voltam às contas de origem. A transferência fica no histórico como estornada.${
        transfer.fee ? " A tarifa continua lançada: ela se estorna na própria conta." : ""
      }`}
      reason={{ kind: "text" }}
      onClose={onClose}
      errorMessage={(error) =>
        error instanceof ProblemError && error.code === "finance.insufficient_balance"
          ? "O estorno deixaria a conta de destino sem saldo (o cofre não fica negativo)."
          : problemMessage(error)
      }
      onConfirm={async (reason) => {
        try {
          await finance.reverseTransfer(transfer.id, { reason });
          onDone();
        } finally {
          onSettled();
        }
      }}
    />
  );
}
function Transfers() {
  const { finance, canAt, session, timezone } = useCommerce();
  const [kind, setKind] = useState(""),
    [status, setStatus] = useState(""),
    [create, setCreate] = useState(false),
    [remove, setRemove] = useState<C.FinanceTransfer | null>(null),
    [confirm, setConfirm] = useState<C.FinanceTransfer | null>(null),
    [result, setResult] = useState("");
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
  const accounts = useLoad(useCallback(() => finance.accounts({}), [finance]));
  const disabledReason = useTransferLock(accounts.data?.items);
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Movimentação entre contas">
        <Notice>
          Banco e cofre do mesmo CNPJ, em contas diferentes. O depósito sai do cofre agora e fica em trânsito até a
          confirmação. O caixa se movimenta pela sessão.
        </Notice>
        {accounts.data?.items.some(
          (a) => a.status === "active" && ["bank", "safe"].includes(a.kind) && canAt(a.unitId, "finance.write"),
        ) && <Button onClick={() => setCreate(true)}>Nova transferência ou depósito</Button>}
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
            options={{ in_transit: "Em trânsito", done: "Concluída", reversed: "Estornadas" }}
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
                <p>
                  {t.status === "reversed" ? (
                    <Badge variant="secondary">Estornada</Badge>
                  ) : t.status === "in_transit" ? (
                    "Em trânsito"
                  ) : (
                    "Concluída"
                  )}
                </p>
              </td>
              <td>
                {t.from.name} → {t.to.name}
                <p>{t.note}</p>
                {t.receiveNote && <p>Confirmação: {t.receiveNote}</p>}
              </td>
              <td>
                {formatMoney(t.amount)} / {t.receivedAmount === null ? "—" : formatMoney(t.receivedAmount)}
                <p className="text-xs text-muted-foreground">
                  {formatDate(t.movedOn)}
                  {t.receivedOn && t.receivedOn !== t.movedOn ? ` / ${formatDate(t.receivedOn)}` : ""}
                </p>
              </td>
              <td>
                <Stamp value={t.recorded} />
                {t.reversed && (
                  <>
                    <p>
                      Estornada por {t.reversed.name} em {dateTime(t.reversed.at, timezone)}
                    </p>
                    <p>Motivo: {t.reversed.reason}</p>
                  </>
                )}
                {t.received && (
                  <p>
                    Recebido: <Stamp value={t.received} />
                  </p>
                )}
              </td>
              <td>
                <RecordActions
                  label={`${C.FINANCE_TRANSFER_KIND_LABELS[t.kind]} · ${t.from.name} → ${t.to.name} · ${dateTime(t.recorded.at, timezone)}`}
                  items={[
                    {
                      key: "delete",
                      label: "Excluir",
                      tone: "danger",
                      disabledReason: disabledReason(t),
                      onSelect: () => setRemove(t),
                    },
                  ]}
                />
                {canAt(accounts.data?.items.find((a) => a.id === t.to.id)?.unitId ?? null, "finance.write") &&
                  t.kind === "deposit" &&
                  t.status === "in_transit" && (
                    <Button
                      variant="outline"
                      onClick={() => {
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
      {remove && (
        <ReverseTransferDialog
          transfer={remove}
          onClose={() => setRemove(null)}
          onDone={() => setResult("Transferência estornada.")}
          onSettled={() => {
            list.reload();
            accounts.reload();
          }}
        />
      )}
      {create && (
        <Modal title="Nova transferência ou depósito" onClose={() => setCreate(false)}>
          <LoadState state={accounts} />
          {accounts.data && (
            <TransferForm
              accounts={accounts.data.items.filter((a) => a.status === "active")}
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
          <DepositConfirmation
            transfer={confirm}
            own={confirm.recorded.userId === session.user.id}
            onSave={async (v) => {
              await finance.confirmDeposit(confirm.id, v);
              setConfirm(null);
              list.reload();
              accounts.reload();
              setResult("Depósito confirmado no extrato.");
            }}
          />
        </Modal>
      )}
    </>
  );
}
const depositSchema = z
  .object({
    receivedAmount: brazilianMoneySchema(),
    receivedOn: z.string(),
    note: z.string(),
    confirmation: z.literal(true, { error: "Confirme os dados antes de continuar" }),
  })
  .transform(contractInput(C.FinanceDepositConfirmRequestSchema));
export function DepositConfirmation({
  transfer,
  own,
  onSave,
}: {
  transfer: C.FinanceTransfer;
  own: boolean;
  onSave: (value: C.FinanceDepositConfirmRequest) => Promise<void>;
}) {
  const { timezone } = useCommerce();
  const form = useForm({
    defaultValues: {
      receivedAmount: transfer.amount.replace(".", ","),
      receivedOn: unitToday(timezone),
      note: "",
      confirmation: false,
    },
  });
  const value = useWatch({ control: form.control, name: "receivedAmount" });
  const parsed = brazilianMoneySchema().safeParse(value);
  const blocked = own && parsed.success && C.moneyToCents(parsed.data) !== C.moneyToCents(transfer.amount);
  const [error, setError] = useState<unknown>();
  const sending = useRef(false);
  return (
    <FormProvider {...form}>
      <form
        method="post"
        noValidate
        className="space-y-5"
        onSubmit={(event) => {
          void form.handleSubmit(async (values) => {
            if (sending.current) return;
            form.clearErrors();
            setError(undefined);
            const result = depositSchema.safeParse(values);
            if (!result.success) {
              for (const issue of result.error.issues)
                form.setError(issue.path.join(".") as "receivedAmount" | "receivedOn" | "note" | "confirmation", {
                  message: issue.message,
                });
              return;
            }
            // Reconfere o valor enviado, inclusive no envio implícito pelo Enter.
            if (own && C.moneyToCents(result.data.receivedAmount) !== C.moneyToCents(transfer.amount)) return;
            sending.current = true;
            try {
              await onSave(result.data);
            } catch (e) {
              setError(e);
              for (const issue of problemFieldErrors(e)) {
                if (issue.path === "receivedAmount" || issue.path === "receivedOn" || issue.path === "note") {
                  form.setError(issue.path, { message: issue.message });
                  form.setFocus(issue.path);
                }
              }
            } finally {
              sending.current = false;
            }
          })(event);
        }}
      >
        <SupplyError error={error} />
        <p>
          {transfer.from.name} → {transfer.to.name}
        </p>
        <p>Enviado: {formatMoney(transfer.amount)}</p>
        {blocked && <Notice>Outra pessoa confirma o depósito com diferença.</Notice>}
        <fieldset disabled={form.formState.isSubmitting} className="space-y-5">
          <Field name="receivedAmount" label="Valor recebido" type="money" />
          <Field name="receivedOn" label="Data do crédito no banco" type="date" help="Como aparece no extrato." />
          <Field
            name="note"
            label="Nota da confirmação"
            type="textarea"
            help="Obrigatória se o valor recebido for diferente do enviado."
          />
          <Check name="confirmation" label="Conferi os dados e confirmo esta operação" />
        </fieldset>
        {!blocked && (
          <Button type="submit" loading={form.formState.isSubmitting}>
            Confirmar recebimento no banco
          </Button>
        )}
      </form>
    </FormProvider>
  );
}
const schema = z
  .object({
    kind: C.FinanceTransferKindSchema,
    fromAccountId: z.string(),
    toAccountId: z.string(),
    amount: brazilianMoneySchema(),
    movedOn: z.string(),
    note: z.string(),
  })
  .transform(contractInput(C.FinanceTransferCreateRequestSchema));
function TransferForm({ accounts, onDone }: { accounts: C.FinanceAccount[]; onDone: () => void }) {
  const { finance, timezone } = useCommerce();
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        kind: "transfer",
        fromAccountId: "",
        toAccountId: "",
        amount: "0,00",
        movedOn: unitToday(timezone),
        note: "",
      }}
      label="Confirmar movimentação"
      onSave={async (v) => {
        await finance.createTransfer(v);
        onDone();
      }}
    >
      <Field name="kind" label="Tipo da movimentação" options={C.FINANCE_TRANSFER_KIND_LABELS} />
      <TransferAccounts accounts={accounts} />
      <Field name="amount" label="Valor a transferir" type="money" />
      <Field name="movedOn" label="Data da movimentação" type="date" help="Como aparece no extrato do banco." />
      <Field name="note" label="Nota" type="textarea" />
    </CommerceForm>
  );
}
export function TransferAccounts({ accounts }: { accounts: C.FinanceAccount[] }) {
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
