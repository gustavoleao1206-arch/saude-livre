"use client";
import { useCallback, useState } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import { contractInput } from "@/features/sales/validation";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Switch } from "@/components/ui/switch";
import { FormField } from "@/components/ds/form-field";
import {
  Section,
  useLoad,
  SupplyError,
  SupplyForm,
  Field,
  Notice,
  Result,
  formatMoney,
  brazilianMoneySchema,
  moneyInput,
} from "@/features/sales/shared";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { useFinanceWorkspace } from "../workspace/rollout";
import { LoadingRows, useIntercompany } from "./shared";

export function IntercompanySettingsCard() {
  const session = useSession();
  // Na tela nova, estas regras ficam junto das outras; o cartão só serve a quem não lê o Financeiro.
  const included = useFinanceWorkspace() && session.permissions.includes("finance.read");
  if (
    included ||
    !session.networkPermissions.some(
      (permission) => permission === "finance.read" || permission === "admin.settings.manage",
    )
  )
    return null;
  return (
    <div className="mt-6">
      <Settings
        key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.networkPermissions.join()}`}
      />
    </div>
  );
}
function NetworkSwitch() {
  const { control } = useFormContext();
  return (
    <FormField
      control={control}
      name="crossEntityEnabled"
      label="Doses e transferências entre CNPJs"
      help="Ligue só depois da palavra do contador e do acordo entre os CNPJs."
    >
      {(field, a11y) => (
        <Switch
          {...a11y}
          ref={field.ref}
          checked={field.value}
          onCheckedChange={field.onChange}
          onBlur={field.onBlur}
          className="border-foreground/60 data-unchecked:bg-muted-foreground motion-reduce:transition-none [&_span]:motion-reduce:transition-none"
        />
      )}
    </FormField>
  );
}
function Settings() {
  const { data, session } = useIntercompany();
  const state = useLoad(useCallback(() => data.settings(), [data]));
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState("");
  const settings = state.data;
  const feeSchema = z
    .object({ version: z.number(), feePerDose: brazilianMoneySchema() })
    .transform(contractInput(C.IntercompanySettingsUpdateSchema));
  async function save(input: C.IntercompanySettingsUpdate) {
    setNotice("");
    setResult("");
    try {
      await data.updateSettings(input);
      setResult("Configurações do acerto salvas.");
      state.reload();
    } catch (error) {
      if (error instanceof ProblemError && error.code === "resource.version_conflict") {
        setNotice(
          `${problemMessage(error)} A configuração será recarregada. Confira os novos valores antes de salvar novamente.`,
        );
        state.reload();
      }
      throw error;
    }
  }
  return (
    <Section title="Acerto entre CNPJs">
      <SupplyError error={state.error} reload={state.reload} />
      {state.loading && <LoadingRows />}
      {notice && (
        <p role="alert" className="rounded-lg border p-4">
          {notice}
        </p>
      )}
      <Result>{result}</Result>
      {!state.loading && !state.error && settings && (
        <>
          <Notice>
            <p>
              {settings.crossEntityEnabled
                ? "Doses e transferências entre CNPJs estão ligadas na rede."
                : "Doses e transferências entre CNPJs estão desligadas na rede."}
            </p>
            <p>Taxa por dose: {formatMoney(settings.feePerDose)}.</p>
          </Notice>
          <div className="grid gap-6 lg:grid-cols-2">
            {session.networkPermissions.includes("admin.settings.manage") && (
              <SupplyForm
                key={`switch:${settings.version}`}
                schema={C.IntercompanySettingsUpdateSchema}
                defaults={{ version: settings.version, crossEntityEnabled: settings.crossEntityEnabled }}
                label="Salvar chave da rede"
                onSave={save}
                preventUnchanged
              >
                <NetworkSwitch />
              </SupplyForm>
            )}
            {session.networkPermissions.includes("finance.settings.manage") && (
              <SupplyForm
                key={`fee:${settings.version}`}
                schema={feeSchema}
                defaults={{ version: settings.version, feePerDose: moneyInput(settings.feePerDose) }}
                label="Salvar taxa por dose"
                onSave={save}
                preventUnchanged
              >
                <Field
                  name="feePerDose"
                  label="Taxa por dose (R$)"
                  type="money"
                  help="Vale para as doses aplicadas depois da mudança."
                />
              </SupplyForm>
            )}
          </div>
        </>
      )}
    </Section>
  );
}
