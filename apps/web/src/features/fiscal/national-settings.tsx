"use client";
import { useId } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Field } from "./shared";

export function nationalDefaults(n?: C.FiscalNationalSettings) {
  return {
    environment: n?.environment ?? "disabled",
    nbsCode: n?.nbsCode ?? "",
    specialTaxRegime: n?.specialTaxRegime ?? "0",
    dpsSeries: n?.dpsSeries ?? "",
    dpsNextNumber: n?.dpsNextNumber ?? 1,
    sendIssRate: n?.sendIssRate ?? false,
    approximateTaxes: n?.approximateTaxes ?? { federal: "", state: "", municipal: "" },
    ibsCbs: {
      cst: n?.ibsCbs.cst ?? "",
      classCode: n?.ibsCbs.classCode ?? "",
      operationIndicator: n?.ibsCbs.operationIndicator ?? "",
    },
  };
}

function Digits({
  name,
  label,
  length,
  help,
  required = false,
}: {
  name: string;
  label: string;
  length: number;
  help?: string;
  required?: boolean;
}) {
  const { control } = useFormContext();
  return (
    <FormField control={control} name={name} label={label} help={help}>
      {(field, a11y) => (
        <Input
          {...field}
          {...a11y}
          value={String(field.value ?? "")}
          inputMode="numeric"
          maxLength={length}
          aria-required={required}
          onChange={(e) => field.onChange(e.target.value.replace(/\D/g, ""))}
        />
      )}
    </FormField>
  );
}

export function NationalSettingsFields({
  certificateConfigured,
  onUpload,
}: {
  certificateConfigured: boolean;
  onUpload: () => void;
}) {
  const { control, watch, setValue, getFieldState, formState } = useFormContext();
  const environment = watch("national.environment");
  const required = environment !== "disabled";
  const taxesError = getFieldState("national.approximateTaxes", formState).error?.message;
  const taxesId = useId();
  return (
    <section className="min-w-0 space-y-4 border-t pt-5" aria-label="Emissor nacional da NFS-e">
      <h3 className="font-semibold">Emissor nacional da NFS-e</h3>
      <p className="text-sm text-muted-foreground">
        Confirme os códigos e percentuais com o contador. Com o emissor desligado, os campos são opcionais.
      </p>
      <Field
        name="national.environment"
        label="Ambiente"
        options={C.FISCAL_NATIONAL_ENVIRONMENT_LABELS}
        help="Produção Restrita = testes, sem valor fiscal."
      />
      {environment === "production" && (
        <p role="status" className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">
          Nota com valor fiscal. Só depois da homologação na Produção Restrita.
        </p>
      )}
      {!certificateConfigured && (
        <div className="space-y-2 text-sm">
          <p>Envie o certificado A1 deste CNPJ para ligar o emissor nacional.</p>
          <Button type="button" variant="outline" onClick={onUpload}>
            Enviar certificado A1
          </Button>
        </div>
      )}
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Digits
          name="national.nbsCode"
          label="Código NBS"
          length={9}
          help="Nomenclatura Brasileira de Serviços: 9 dígitos, informados pelo contador."
          required={required}
        />
        <Field
          name="national.specialTaxRegime"
          label="Regime especial"
          options={C.FISCAL_SPECIAL_TAX_REGIME_LABELS}
          help={"“Nenhum” na maioria dos casos. Confirme com o contador."}
        />
        <Digits
          name="national.dpsSeries"
          label="Série da DPS"
          length={5}
          help="De 1 a 5 dígitos, do aplicativo próprio; confirmada no primeiro envio."
          required={required}
        />
        <Digits
          name="national.dpsNextNumber"
          label="Próximo número da DPS"
          length={15}
          help="Só avança. Use para continuar a numeração de outro emissor."
        />
      </div>
      <FormField
        control={control}
        name="national.sendIssRate"
        label="Informar a alíquota do ISS na DPS"
        help="Só quando o convênio do município com o emissor nacional não está ativo."
      >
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
      <fieldset className="min-w-0 space-y-3" aria-describedby={taxesError ? taxesId : undefined}>
        <legend className="text-sm font-medium">Tributos aproximados (%)</legend>
        <p className="text-sm text-muted-foreground">
          Lei 12.741 (transparência): percentuais informados pelo contador.
        </p>
        {taxesError && (
          <p id={taxesId} role="alert" className="text-sm text-danger">
            {taxesError}
          </p>
        )}
        <div className="grid min-w-0 gap-4 sm:grid-cols-3">
          <Field name="national.approximateTaxes.federal" label="Federal (%)" required={required} />
          <Field name="national.approximateTaxes.state" label="Estadual (%)" required={required} />
          <Field name="national.approximateTaxes.municipal" label="Municipal (%)" required={required} />
        </div>
      </fieldset>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Digits
          name="national.ibsCbs.cst"
          label="CST do IBS e da CBS"
          length={3}
          help="3 dígitos, informados pelo contador."
          required={required}
        />
        <Digits
          name="national.ibsCbs.classCode"
          label="Classificação tributária"
          length={6}
          help="6 dígitos, começando pelo CST; informados pelo contador."
          required={required}
        />
      </div>
      <Digits
        name="national.ibsCbs.operationIndicator"
        label="Indicador da operação"
        length={6}
        help="Opcional. Deixe vazio quando a classificação não tem IBS/CBS a declarar. Confirme com o contador."
      />
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          setValue("national.ibsCbs.operationIndicator", C.FISCAL_SUGGESTED_OPERATION_INDICATOR, {
            shouldDirty: true,
            shouldValidate: true,
          })
        }
      >
        Usar o sugerido ({C.FISCAL_SUGGESTED_OPERATION_INDICATOR})
      </Button>
    </section>
  );
}
