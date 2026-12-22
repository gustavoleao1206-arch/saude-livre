"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Modal,
  CommerceForm,
  Field,
  Result,
  Notice,
  formatMoney,
  optionsFor,
  brazilianMoneySchema,
  moneyInput,
} from "@/features/sales/shared";
import { FinanceSwitch } from "./workspace/frame";
import { SettingsWorkspace } from "./workspace/settings";
export function FinanceSettingsPage() {
  return (
    <FinanceSwitch
      next={<SettingsWorkspace />}
      classic={
        <CommercePage title="Configurações da unidade" finance permission="finance.read">
          <Settings />
        </CommercePage>
      }
    />
  );
}
function Settings() {
  const { finance, unitId, network, session } = useCommerce();
  const state = useLoad(
    useCallback(
      async () => ({
        settings: await finance.unitSettings(unitId),
        accounts: await finance.accounts({ kind: "bank", status: "active" }),
      }),
      [finance, unitId],
    ),
  );
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState("");
  const schema = z
    .object({
      receivingAccountId: z.string().transform((v) => v || null),
      cashTolerance: brazilianMoneySchema(),
      cashExpenseLimit: brazilianMoneySchema(),
      version: z.number(),
    })
    .transform(contractInput(C.FinanceUnitSettingsUpdateRequestSchema));
  const r = state.data?.settings;
  return (
    <>
      <LoadState state={state} />
      <Result>{result}</Result>
      {r && (
        <Section title={r.unitName}>
          <RecordActions
            variant="detail"
            label={r.unitName}
            items={[
              {
                key: "edit",
                label: "Alterar",
                disabledReason: !network("finance.settings.manage")
                  ? "Gerir estas configurações exige permissão de rede."
                  : null,
                onSelect: () => setEditing(true),
              },
            ]}
          />
          <p>Recebimento: {r.receivingAccount?.name ?? "Não configurado"}</p>
          <p>Tolerância: {formatMoney(r.cashTolerance)}</p>
          <p>Limite por despesa: {formatMoney(r.cashExpenseLimit)}</p>
          {editing && (
            <Modal title="Alterar configurações da unidade" onClose={() => setEditing(false)}>
              <CommerceForm
                key={r.version}
                schema={schema}
                defaults={{
                  receivingAccountId: r.receivingAccount?.id ?? "",
                  cashTolerance: moneyInput(r.cashTolerance),
                  cashExpenseLimit: moneyInput(r.cashExpenseLimit),
                  version: r.version,
                }}
                label="Salvar configurações financeiras"
                onSave={async (v) => {
                  await finance.updateUnitSettings(unitId, v);
                  setEditing(false);
                  state.reload();
                  setResult("Configurações financeiras da unidade salvas.");
                }}
              >
                <Field
                  name="receivingAccountId"
                  label="Conta de recebimento do PIX e das transferências"
                  options={optionsFor(
                    state.data!.accounts.items.filter(
                      (a) => a.legalEntityId === session.units.find((u) => u.id === unitId)?.legalEntityId,
                    ),
                  )}
                />
                <Field name="cashTolerance" label="Tolerância do fechamento do caixa" type="money" />
                <Field name="cashExpenseLimit" label="Limite por despesa do caixa" type="money" />
                <Notice>Uma sessão com despesa sempre exige conferência, mesmo dentro da tolerância.</Notice>
              </CommerceForm>
            </Modal>
          )}
        </Section>
      )}
    </>
  );
}
