"use client";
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
  Notice,
  formatMoney,
  optionsFor,
} from "@/features/sales/shared";
export function AccountsPage() {
  return (
    <CommercePage title="Contas financeiras" finance permission="finance.read">
      <Accounts />
    </CommercePage>
  );
}
function Accounts() {
  const { finance, network, session } = useCommerce();
  const state = useLoad(useCallback(() => finance.accounts({}), [finance]));
  const [edit, setEdit] = useState<C.FinanceAccount | "new" | null>(null),
    [toggle, setToggle] = useState<C.FinanceAccount | null>(null),
    [result, setResult] = useState("");
  const manage = network("finance.settings.manage");
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      <Section title="Contas">
        {manage && <Button onClick={() => setEdit("new")}>Nova conta</Button>}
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
                {manage && a.kind !== "transit" && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => setEdit(a)}>
                      Editar {a.name}
                    </Button>
                    <Button variant="outline" onClick={() => setToggle(a)}>
                      {a.status === "active" ? "Desativar" : "Reativar"} {a.name}
                    </Button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Section>
      {edit && (
        <Modal
          title={edit === "new" ? "Nova conta financeira" : "Editar conta financeira"}
          onClose={() => setEdit(null)}
        >
          <AccountForm
            account={edit === "new" ? undefined : edit}
            onDone={() => {
              setEdit(null);
              state.reload();
              setResult("Conta financeira salva.");
            }}
          />
        </Modal>
      )}
      {toggle && (
        <Modal
          title={toggle.status === "active" ? "Desativar conta" : "Reativar conta"}
          onClose={() => setToggle(null)}
        >
          <CommerceForm
            schema={C.FinanceVersionRequestSchema}
            defaults={{ version: toggle.version }}
            label="Confirmar situação da conta"
            onSave={async (v) => {
              await finance[toggle.status === "active" ? "deactivateAccount" : "reactivateAccount"](toggle.id, v);
              setToggle(null);
              state.reload();
              setResult("Situação da conta atualizada.");
            }}
          >
            <p>{toggle.name}</p>
            <Notice>Uma conta com saldo ou sessão de caixa em uso não pode ser desativada.</Notice>
          </CommerceForm>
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
