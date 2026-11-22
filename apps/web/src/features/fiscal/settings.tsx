"use client";
import { useCallback, useState } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Switch } from "@/components/ui/switch";
import { ProblemError } from "@/lib/api/problem";
import { formatDate } from "@/lib/format";
import { SupplyForm } from "@/features/sales/form-errors";
import { FiscalPage, useFiscal, useLoad, LoadState, Section, Result, Field } from "./shared";
const settingsSchema = z.preprocess((value) => {
  const input = { ...(value as Record<string, unknown>) };
  for (const key of ["municipalRegistration", "municipalityCode", "serviceCode", "serviceDescription"])
    if (typeof input[key] === "string" && !input[key].trim()) input[key] = null;
  for (const key of ["issRate", "cbsRate", "ibsRate"])
    if (typeof input[key] === "string") input[key] = input[key].replace(",", ".");
  return input;
}, C.FiscalSettingsUpdateRequestSchema);
export function FiscalSettingsPage() {
  return (
    <FiscalPage title="Configuração fiscal" settings>
      <Settings />
    </FiscalPage>
  );
}
function Settings() {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.settings(), [api]));
  const [message, setMessage] = useState("");
  return (
    <>
      <Result focusKey={message}>{message}</Result>
      <LoadState state={state} />
      {state.data?.items.length === 0 && <p>Nenhum CNPJ cadastrado na rede.</p>}
      {state.data?.items.map((s) => (
        <Section key={s.legalEntityId} title={s.corporateName}>
          <p className="text-sm">{C.formatCnpj(s.cnpj)}</p>
          <p className="font-medium">
            {!s.configured
              ? "Não configurado"
              : s.enabled
                ? `Emissão ligada desde ${s.enabledAt ? formatDate(s.enabledAt) : "data não informada"}`
                : "Desligada"}
          </p>
          <SupplyForm
            key={s.version}
            schema={settingsSchema}
            defaults={s}
            disabled={state.loading}
            label="Salvar configuração"
            onReload={state.reload}
            onSave={async (input) => {
              setMessage("");
              try {
                await api.updateSettings(s.legalEntityId, input);
                setMessage(`Configuração de ${s.corporateName} salva.`);
                state.reload();
              } catch (e) {
                if (e instanceof ProblemError && e.code === "resource.version_conflict") {
                  setMessage(
                    "A configuração foi alterada por outra pessoa. Recarregando os dados atuais; revise antes de salvar novamente.",
                  );
                  state.reload();
                }
                throw e;
              }
            }}
          >
            <SettingsFields />
          </SupplyForm>
        </Section>
      ))}
      <Section title="Certificado digital">
        <p>Não configurado. Necessário para emitir pelo emissor nacional; a forma de envio está em definição.</p>
      </Section>
    </>
  );
}
function SettingsFields() {
  const { control, watch } = useFormContext();
  const enabled = Boolean(watch("enabled"));
  return (
    <>
      <FormField control={control} name="enabled" label="Emitir nota automaticamente quando a venda for paga">
        {(field, a11y) => (
          <Switch
            {...a11y}
            ref={field.ref}
            checked={Boolean(field.value)}
            onCheckedChange={field.onChange}
            onBlur={field.onBlur}
          />
        )}
      </FormField>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Field name="municipalRegistration" label="Inscrição municipal" required={enabled} />
        <Field name="municipalityCode" label="Código IBGE do município" help="Use 7 dígitos." required={enabled} />
        <Field name="taxRegime" label="Regime tributário" options={C.FISCAL_TAX_REGIME_LABELS} />
        <Field
          name="serviceCode"
          label="Código de tributação nacional do serviço"
          help="Use 6 dígitos."
          required={enabled}
        />
      </div>
      <Field name="serviceDescription" label="Descrição do serviço" type="textarea" required={enabled} />
      <div className="grid min-w-0 gap-4 sm:grid-cols-3">
        <Field name="issRate" label="ISS (%)" help="De 0 a 5%." />
        <Field name="cbsRate" label="CBS (%)" />
        <Field name="ibsRate" label="IBS (%)" />
      </div>
      <p className="text-sm text-muted-foreground">
        Alíquotas de teste de 2026 para CBS e IBS, a confirmar com o contador
      </p>
    </>
  );
}
