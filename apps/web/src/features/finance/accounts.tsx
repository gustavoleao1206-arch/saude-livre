"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Table,
  Modal,
  CommerceForm,
  Field,
  Result,
  formatMoney,
  optionsFor,
} from "@/features/sales/shared";
import { AccountsWorkspace } from "./workspace/accounts";
import { FinanceSwitch } from "./workspace/frame";
export function AccountsPage({ back }: { back?: { href: string; label: string } }) {
  return (
    <FinanceSwitch
      next={<AccountsWorkspace back={back} />}
      classic={
        <CommercePage title="Contas financeiras" finance permission="finance.read">
          {back && (
            <Button asChild variant="outline">
              <Link href={back.href} prefetch={false}>
                {back.label}
              </Link>
            </Button>
          )}
          <Accounts />
        </CommercePage>
      }
    />
  );
}
function Accounts() {
  const { finance, session } = useCommerce();
  const state = useLoad(useCallback(() => finance.accounts({}), [finance]));
  const [result, setResult] = useState("");
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      <Section title="Contas">
        <NewAccount
          onDone={() => {
            state.reload();
            setResult("Conta financeira salva.");
          }}
        />
        <Table caption="Contas financeiras" labels={["Conta", "Tipo / unidade", "Banco", "Saldo", "Situação", "Ações"]}>
          {state.data?.items.map((a) => (
            <tr key={a.id}>
              <td>
                <p>{a.name}</p>
                <p className="text-xs text-muted-foreground">
                  {a.legalEntityName} ·{" "}
                  {session.units.find((u) => u.legalEntityId === a.legalEntityId)?.legalEntityCnpj}
                </p>
              </td>
              <td>
                {C.FINANCE_ACCOUNT_KIND_LABELS[a.kind]} · {a.unitName ?? "Rede"}
              </td>
              <td>{a.kind === "bank" ? `${a.bankCode} · agência ${a.branch} · conta ${a.accountNumber}` : "—"}</td>
              <td>
                {a.balance === null ? (
                  <>
                    <span>—</span>
                    <p className="text-xs">
                      {a.kind === "bank"
                        ? "o saldo total desta conta é da rede"
                        : "Saldo indisponível durante sua sessão de caixa."}
                    </p>
                  </>
                ) : (
                  formatMoney(a.balance)
                )}
              </td>
              <td>{a.status === "active" ? "Ativa" : "Desativada"}</td>
              <td>
                <Link className="block py-2 underline" href={`/financeiro/contas/${a.id}`}>
                  Ver extrato de {a.name}
                </Link>
                <AccountActions
                  account={a}
                  onDone={() => {
                    state.reload();
                    setResult("Conta financeira salva.");
                  }}
                />
              </td>
            </tr>
          ))}
        </Table>
      </Section>
    </>
  );
}
export function AccountActions({
  account,
  onDone,
  variant = "list",
}: {
  account: C.FinanceAccount;
  onDone: () => void;
  variant?: "list" | "detail";
}) {
  const { finance, network } = useCommerce();
  const [edit, setEdit] = useState<C.FinanceAccount | null>(null);
  const [toggle, setToggle] = useState<C.FinanceAccount | null>(null);
  const [remove, setRemove] = useState(false);
  const blocked =
    account.kind === "transit"
      ? "Conta de trânsito: gerida pelo sistema."
      : !network("finance.settings.manage")
        ? "Sem permissão de rede para gerir contas."
        : null;
  return (
    <>
      <RecordActions
        label={account.name}
        variant={variant}
        items={[
          { key: "edit", label: "Alterar", disabledReason: blocked, onSelect: () => setEdit(account) },
          {
            key: "delete",
            label: "Excluir",
            tone: "danger",
            disabledReason: blocked ?? (account.status !== "active" ? "Conta já inativa: use Reativar." : null),
            onSelect: () => setRemove(true),
          },
        ]}
      />
      {!blocked && account.status !== "active" && (
        <Button variant="outline" onClick={() => setToggle(account)}>
          Reativar {account.name}
        </Button>
      )}
      {remove && (
        <DeleteDialog
          effect="deactivate"
          recordName="esta conta"
          description="Ela sai das listas e continua no histórico. Você pode reativá-la depois. Uma conta com saldo ou sessão de caixa em uso não pode ser inativada."
          onClose={() => setRemove(false)}
          onConfirm={async () => {
            await finance.deactivateAccount(account.id, { version: account.version });
            onDone();
          }}
        />
      )}
      {edit && (
        <Modal title="Alterar conta financeira" onClose={() => setEdit(null)}>
          <AccountForm
            account={edit}
            onDone={() => {
              setEdit(null);
              onDone();
            }}
          />
        </Modal>
      )}
      {toggle && (
        <Modal title="Reativar conta" onClose={() => setToggle(null)}>
          <CommerceForm
            schema={C.FinanceVersionRequestSchema}
            defaults={{ version: toggle.version }}
            label="Confirmar situação da conta"
            onSave={async (v) => {
              await finance.reactivateAccount(toggle.id, v);
              setToggle(null);
              onDone();
            }}
          >
            <p>{toggle.name}</p>
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
export function NewAccount({ onDone, quiet = false }: { onDone: () => void; quiet?: boolean }) {
  const { network } = useCommerce();
  const [open, setOpen] = useState(false);
  return (
    <>
      {network("finance.settings.manage") && (
        <Button variant={quiet ? "outline" : "default"} onClick={() => setOpen(true)}>
          Nova conta
        </Button>
      )}
      {open && (
        <Modal title="Nova conta financeira" onClose={() => setOpen(false)}>
          <AccountForm
            onDone={() => {
              setOpen(false);
              onDone();
            }}
          />
        </Modal>
      )}
    </>
  );
}

function AccountForm({ account, onDone }: { account?: C.FinanceAccount; onDone: () => void }) {
  const { finance, session, unitId } = useCommerce();
  return (
    <CommerceForm
      schema={account ? C.FinanceAccountUpdateRequestSchema : C.FinanceAccountCreateRequestSchema}
      defaults={
        account
          ? { ...account }
          : {
              kind: "cash_register",
              name: "",
              unitId,
              legalEntityId: session.units.find((u) => u.id === unitId)?.legalEntityId ?? null,
              bankCode: null,
              branch: null,
              accountNumber: null,
            }
      }
      label="Salvar conta"
      onSave={async (v) => {
        if (account) await finance.updateAccount(account.id, C.FinanceAccountUpdateRequestSchema.parse(v));
        else await finance.createAccount(C.FinanceAccountCreateRequestSchema.parse(v));
        onDone();
      }}
    >
      <Field name="name" label="Nome da conta" />
      {account ? (
        <p>
          Tipo, CNPJ e unidade são fixos: {C.FINANCE_ACCOUNT_KIND_LABELS[account.kind]} · {account.legalEntityName} ·{" "}
          {account.unitName ?? "Rede"}
        </p>
      ) : (
        <>
          <Field
            name="kind"
            label="Tipo da conta"
            options={{ bank: "Conta bancária", cash_register: "Caixa", safe: "Cofre" }}
          />
          <Field name="unitId" label="Unidade (opcional para banco)" options={optionsFor(session.units)} />
        </>
      )}
      <BankFields kind={account?.kind} />
    </CommerceForm>
  );
}
function BankFields({ kind }: { kind?: C.FinanceAccountKind }) {
  const { control } = useFormContext();
  const current = useWatch({ control, name: "kind" });
  const { session } = useCommerce();
  if ((kind ?? current) !== "bank") return null;
  return (
    <>
      {!kind && (
        <Field
          name="legalEntityId"
          label="CNPJ da conta"
          options={Object.fromEntries(
            session.units.map((u) => [u.legalEntityId, `${u.legalEntityName} · ${u.legalEntityCnpj}`]),
          )}
        />
      )}
      <Field name="bankCode" label="Código do banco" help="3 dígitos, como 001." />
      <Field name="branch" label="Agência" />
      <Field name="accountNumber" label="Número da conta" />
    </>
  );
}
