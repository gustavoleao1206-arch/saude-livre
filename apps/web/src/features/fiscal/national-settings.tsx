"use client";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Digits, Help, ToggleField } from "./config-controls";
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
      {!certificateConfigured && (
        <div className="space-y-2">
          <p>Envie o certificado A1 deste CNPJ para ligar o emissor nacional.</p>
          <Button type="button" variant="outline" onClick={onUpload}>
            Enviar certificado A1
          </Button>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Digits name="national.nbsCode" label="Código NBS" length={9} />
          <Help text="Código da Nomenclatura Brasileira de Serviços, 9 dígitos. Confirme com o contador." />
        </div>
        <Field name="national.specialTaxRegime" label="Regime especial" options={C.FISCAL_SPECIAL_TAX_REGIME_LABELS} />
      </div>
      <ToggleField name="national.sendIssRate" label="Informar a alíquota do ISS na DPS" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Digits name="national.ibsCbs.cst" label="CST do IBS e da CBS" length={3} />
        <div>
          <Digits name="national.ibsCbs.classCode" label="Classificação tributária" length={6} />
          <Help text="Os 3 primeiros dígitos são o CST." />
        </div>
      </div>
      <Digits
        name="national.ibsCbs.operationIndicator"
        label="Indicador da operação"
        length={6}
        help="cIndOp. Confirme com o contador."
      />
    </section>
  );
}
