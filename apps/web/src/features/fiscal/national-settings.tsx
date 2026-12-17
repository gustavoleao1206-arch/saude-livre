"use client";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Digits, ToggleField } from "./config-controls";
import { Field } from "./shared";

export function nationalDefaults(n?: C.FiscalNationalSettings) {
  return {
    environment: n?.environment ?? "disabled",
    nbsCode: n?.nbsCode ?? "",
    specialTaxRegime: n?.specialTaxRegime ?? "0",
    dpsSeries: n?.dpsSeries ?? "",
    dpsNextNumber: n?.dpsNextNumber ?? 1,
    sendIssRate: n?.sendIssRate ?? false,
    approximateTaxes: {
      federal: n?.approximateTaxes?.federal.replace(".", ",") ?? "",
      state: n?.approximateTaxes?.state.replace(".", ",") ?? "",
      municipal: n?.approximateTaxes?.municipal.replace(".", ",") ?? "",
    },
    ibsCbs: {
      cst: n?.ibsCbs.cst ?? "",
      classCode: n?.ibsCbs.classCode ?? "",
      operationIndicator: n?.ibsCbs.operationIndicator ?? "",
    },
  };
}

export function NationalSettingsFields({
  certificateConfigured,
  onUpload,
}: {
  certificateConfigured: boolean;
  onUpload: () => void;
}) {
  const { watch, setValue } = useFormContext();
  const required = watch("national.environment") !== "disabled";
  return (
    <section className="min-w-0 space-y-4" aria-label="Emissor nacional da NFS-e">
      <h3 className="font-semibold">Emissor nacional da NFS-e</h3>
      <Field name="serviceCode" label="Código de tributação nacional do serviço" help="Use 6 dígitos." />
      <Field name="serviceDescription" label="Descrição do serviço" type="textarea" />
      <Field
        name="national.environment"
        label="Ambiente"
        options={C.FISCAL_NATIONAL_ENVIRONMENT_LABELS}
        help="Produção Restrita = testes, sem valor fiscal."
      />
      <p className="rounded-lg border p-3">
        Produção emite notas com valor fiscal. Só com o OK do proprietário e do contador.
      </p>
      {watch("national.environment") === "production" && watch("enabled") && (
        <div className="space-y-2 rounded-lg border border-warning p-3">
          {watch("municipalityCode") === "2704302" && (
            <p className="text-sm">
              A SEFAZ de Maceió orienta o uso do GissOnline. A adesão ao padrão nacional, por si só, não habilita a API
              nacional para este CNPJ.
            </p>
          )}
          <ToggleField
            name="national.productionChannelConfirmed"
            label="Confirmei a autorização da API nacional para este CNPJ, regime e competência"
            help="Confira a habilitação com o município e a contabilidade. A confirmação fica na auditoria. Concilie obrigações antigas individualmente."
          />
        </div>
      )}
      {!certificateConfigured && (
        <div className="space-y-2">
          <p>Envie o certificado A1 deste CNPJ para ligar o emissor nacional.</p>
          <Button type="button" variant="outline" onClick={onUpload}>
            Enviar certificado A1
          </Button>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Digits
          name="national.nbsCode"
          label="Código NBS"
          length={9}
          required={required}
          help="Nomenclatura Brasileira de Serviços: 9 dígitos, informados pelo contador."
        />
        <Field
          name="national.specialTaxRegime"
          label="Regime especial"
          options={C.FISCAL_SPECIAL_TAX_REGIME_LABELS}
          help="“Nenhum” na maioria dos casos. Confirme com o contador."
        />
      </div>
      <ToggleField
        name="national.sendIssRate"
        label="Informar a alíquota do ISS na DPS"
        help="Só quando o convênio do município com o emissor nacional não está ativo."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Digits
          name="national.ibsCbs.cst"
          label="CST do IBS e da CBS"
          length={3}
          required={required}
          help="3 dígitos, informados pelo contador."
        />
        <Digits
          name="national.ibsCbs.classCode"
          label="Classificação tributária"
          length={6}
          required={required}
          help="6 dígitos, começando pelo CST; informados pelo contador."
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
