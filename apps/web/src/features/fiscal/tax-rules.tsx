"use client";
import { useCallback, useState } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { useFiscal, useLoad, LoadState, Table, Field, Modal, dateTime } from "./shared";
import { decimal, validPercent, ToggleField } from "./config-controls";
const ratePreset = {
  validFrom: "2026-01-01",
  validTo: "2026-12-31",
  cbsRate: "0,90",
  ibsStateRate: "0,10",
  ibsMunicipalRate: "0,00",
  excludeIss: true,
  excludePisCofins: false,
  addsToNoteTotal: false,
  legalBasis: "LC 214/2025, arts. 343 e 346 (alíquotas de teste de 2026)",
};
const classPreset = {
  cst: "200",
  classCode: "200029",
  description: "Serviços de saúde humana do Anexo III (vacinação)",
  cbsReduction: "60",
  ibsStateReduction: "60",
  ibsMunicipalReduction: "60",
  nbsCodes: "123011900",
  validFrom: "2026-01-01",
  validTo: "",
  legalBasis: "LC 214/2025, art. 128, II, art. 130 e Anexo III, item 20",
};
function normalize(value: unknown) {
  const v = { ...(value as Record<string, unknown>) };
  for (const key of ["validTo", "municipalityCode", "source"]) if (v[key] === "") v[key] = null;
  for (const key of [
    "cbsRate",
    "ibsStateRate",
    "ibsMunicipalRate",
    "cbsReduction",
    "ibsStateReduction",
    "ibsMunicipalReduction",
  ])
    if (key in v) v[key] = decimal(v[key]);
  if (typeof v.nbsCodes === "string") v.nbsCodes = v.nbsCodes.split(/[\s,;]+/).filter(Boolean);
  return v;
}
const rateSchema = z.preprocess(normalize, C.FiscalTaxRateCreateSchema),
  classSchema = z.preprocess(normalize, C.FiscalTaxClassificationCreateSchema);
function Preset({ classification }: { classification: boolean }) {
  const { setValue } = useFormContext();
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          Object.entries(classification ? classPreset : ratePreset).forEach(([k, v]) =>
            setValue(k, v, { shouldDirty: true, shouldValidate: true }),
          )
        }
      >
        Preencher com os valores de 2026
      </Button>
      <p>Confira com o contador antes de salvar.</p>
    </div>
  );
}
function RuleFields({ classification }: { classification: boolean }) {
  return (
    <>
      <Preset classification={classification} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="validFrom" label="Início da vigência" type="date" />
        <Field name="validTo" label="Fim da vigência" type="date" help="Vazio = sem fim." />
      </div>
      {classification ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="cst" label="CST" />
            <Field name="classCode" label="cClassTrib" />
          </div>
          <Field name="description" label="Descrição" />
          <Field name="nbsCodes" label="Códigos NBS" help="Separe os códigos por vírgula." />
          <div className="grid gap-4 sm:grid-cols-3">
            {[
              ["cbsReduction", "Redução CBS (%)"],
              ["ibsStateReduction", "Redução IBS estadual (%)"],
              ["ibsMunicipalReduction", "Redução IBS municipal (%)"],
            ].map(([name, label]) => (
              <Field key={name} name={name!} label={label!} />
            ))}
          </div>
        </>
      ) : (
        <>
          <Field name="municipalityCode" label="Município (IBGE)" help="Vazio = todos os municípios." />
          <div className="grid gap-4 sm:grid-cols-3">
            {[
              ["cbsRate", "CBS (%)"],
              ["ibsStateRate", "IBS estadual (%)"],
              ["ibsMunicipalRate", "IBS municipal (%)"],
            ].map(([name, label]) => (
              <Field key={name} name={name!} label={label!} />
            ))}
          </div>
          <ToggleField name="excludeIss" label="Base sem o ISS" />
          <ToggleField name="excludePisCofins" label="Base sem PIS e COFINS" />
          <ToggleField name="addsToNoteTotal" label="Soma ao total da nota" />
          <Field name="source" label="Fonte" />
        </>
      )}
      <Field name="legalBasis" label="Base legal" type="textarea" />
    </>
  );
}
export function TaxRules({ onChanged }: { onChanged: () => void }) {
  const { api, timezone } = useFiscal();
  const state = useLoad(useCallback(() => api.taxRules(), [api]));
  const { watch } = useFormContext();
  const iss = watch("issRate"),
    municipality = watch("municipalityCode"),
    classCode = watch("national.ibsCbs.classCode");
  const [dialog, setDialog] = useState<"rate" | "classification" | { id: string; classification: boolean } | null>(
    null,
  );
  const [message, setMessage] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const active = (r: C.FiscalTaxRate | C.FiscalTaxClassification) =>
    !r.revoked && r.validFrom <= today && (!r.validTo || r.validTo >= today);
  const rates = state.data?.rates.filter(active);
  const rate = rates?.find((r) => r.municipalityCode === municipality) ?? rates?.find((r) => !r.municipalityCode);
  const classification = state.data?.classifications.find((r) => active(r) && r.classCode === classCode);
  const simulation =
    rate && classification && validPercent(iss, 5)
      ? C.computeIbsCbs({
          serviceCents: 58000n,
          unconditionalDiscountCents: 0n,
          issCents: C.fiscalIssCents(58000n, decimal(iss)),
          pisCofinsCents: 0n,
          excludeIss: rate.excludeIss,
          excludePisCofins: rate.excludePisCofins,
          nominal: { cbs: rate.cbsRate, ibsState: rate.ibsStateRate, ibsMunicipal: rate.ibsMunicipalRate },
          reduction: {
            cbs: classification.cbsReduction,
            ibsState: classification.ibsStateReduction,
            ibsMunicipal: classification.ibsMunicipalReduction,
          },
        })
      : null;
  const status = (r: C.FiscalTaxRate | C.FiscalTaxClassification) =>
    r.revoked
      ? `Revogada: ${r.revoked.reason}`
      : r.validFrom > today
        ? "Futura"
        : r.validTo && r.validTo < today
          ? "Encerrada"
          : "Vigente";
  const period = (r: C.FiscalTaxRate | C.FiscalTaxClassification) =>
    `${C.formatFiscalDate(r.validFrom)} a ${r.validTo ? C.formatFiscalDate(r.validTo) : "sem fim"}`;
  function changed() {
    setDialog(null);
    setMessage("Regra fiscal salva.");
    state.reload();
    onChanged();
  }
  return (
    <div className="space-y-5 min-w-0">
      <p>Regras da rede: valem para todos os CNPJs. Para corrigir, revogue e cadastre novamente.</p>
      <p role="status">{message}</p>
      <LoadState state={state} />
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => setDialog("rate")}>Nova alíquota</Button>
        <Button variant="outline" onClick={() => setDialog("classification")}>
          Nova classificação
        </Button>
      </div>
      <Table
        caption="Alíquotas por vigência"
        labels={[
          "Vigência",
          "Município",
          "CBS / IBS estadual / municipal",
          "Base e total",
          "Base legal / fonte",
          "Cadastro",
          "Situação",
          "Ação",
        ]}
      >
        {state.data && !state.data.rates.length && (
          <tr>
            <td colSpan={8}>Nenhuma alíquota cadastrada.</td>
          </tr>
        )}
        {state.data?.rates.map((r) => (
          <tr key={r.id}>
            <td>{period(r)}</td>
            <td>{r.municipalityCode ?? "Todos"}</td>
            <td>{[r.cbsRate, r.ibsStateRate, r.ibsMunicipalRate].map(C.formatFiscalPercent).join(" / ")}</td>
            <td>
              Base sem o ISS: {r.excludeIss ? "Sim" : "Não"}
              <br />
              Base sem PIS/COFINS: {r.excludePisCofins ? "Sim" : "Não"}
              <br />
              Soma ao total da nota: {r.addsToNoteTotal ? "Sim" : "Não"}
            </td>
            <td>
              {r.legalBasis}
              <br />
              {r.source ?? "Fonte não informada"}
            </td>
            <td>
              {r.created.name}
              <br />
              {dateTime(r.created.at, timezone)}
            </td>
            <td>{status(r)}</td>
            <td>
              {!r.revoked && (
                <Button variant="outline" onClick={() => setDialog({ id: r.id, classification: false })}>
                  Revogar
                </Button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <Table
        caption="Classificações tributárias"
        labels={[
          "CST / cClassTrib",
          "Descrição",
          "Reduções CBS / IBS estadual / municipal",
          "NBS",
          "Vigência",
          "Base legal",
          "Cadastro",
          "Situação",
          "Ação",
        ]}
      >
        {state.data && !state.data.classifications.length && (
          <tr>
            <td colSpan={9}>Nenhuma classificação cadastrada.</td>
          </tr>
        )}
        {state.data?.classifications.map((r) => (
          <tr key={r.id}>
            <td>
              {r.cst} / {r.classCode}
            </td>
            <td>{r.description}</td>
            <td>
              {[r.cbsReduction, r.ibsStateReduction, r.ibsMunicipalReduction].map(C.formatFiscalPercent).join(" / ")}
            </td>
            <td>{r.nbsCodes.join(", ") || "Todos"}</td>
            <td>{period(r)}</td>
            <td>{r.legalBasis}</td>
            <td>
              {r.created.name}
              <br />
              {dateTime(r.created.at, timezone)}
            </td>
            <td>{status(r)}</td>
            <td>
              {!r.revoked && (
                <Button variant="outline" onClick={() => setDialog({ id: r.id, classification: true })}>
                  Revogar
                </Button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <section className="space-y-3 rounded-lg bg-muted/40 p-4">
        <h3 className="font-semibold">Numa nota de R$ 580,00 com o ISS desta configuração</h3>
        {simulation ? (
          <dl className="grid gap-3 sm:grid-cols-5">
            {[
              ["Base", simulation.baseCents],
              ["CBS", simulation.cbs.amountCents],
              ["IBS estadual", simulation.ibsState.amountCents],
              ["IBS municipal", simulation.ibsMunicipal.amountCents],
              ["Total", simulation.totalCents],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt>{label as string}</dt>
                <dd className="font-medium">{C.formatFiscalMoney(value as bigint)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>
            {validPercent(iss, 5)
              ? "Cadastre a alíquota e a classificação do período."
              : "Informe um ISS válido para simular."}
          </p>
        )}
        <p>Valor informativo: na nota, quem calcula é a Sefin.</p>
      </section>
      <details>
        <summary className="cursor-pointer py-3 font-medium">Alíquotas fixas (usadas só sem regra vigente)</summary>
        <div className="space-y-4">
          <Field name="cbsRate" label="CBS fixa (%)" />
          <Field name="ibsRate" label="IBS fixo (%)" />
          <Button type="submit" form="fiscal-settings">
            Salvar alíquotas fixas
          </Button>
        </div>
      </details>
      {dialog && (
        <Modal
          title={
            typeof dialog === "object"
              ? "Revogar regra fiscal"
              : dialog === "rate"
                ? "Nova alíquota"
                : "Nova classificação"
          }
          description={
            typeof dialog === "object"
              ? "Informe o motivo, de 5 a 300 caracteres. A regra permanece no histórico das notas."
              : "Confira a vigência, a base legal e os valores com o contador antes de salvar."
          }
          onClose={() => setDialog(null)}
        >
          {typeof dialog === "object" ? (
            <SupplyForm
              schema={C.FiscalTaxRevokeSchema}
              defaults={{ reason: "" }}
              label="Confirmar revogação"
              onSave={async (input) => {
                if (dialog.classification) await api.revokeTaxClassification(dialog.id, input);
                else await api.revokeTaxRate(dialog.id, input);
                changed();
              }}
            >
              <Field name="reason" label="Motivo da revogação" type="textarea" />
            </SupplyForm>
          ) : dialog === "rate" ? (
            <SupplyForm
              schema={rateSchema}
              defaults={{
                validFrom: "",
                validTo: "",
                municipalityCode: "",
                cbsRate: "",
                ibsStateRate: "",
                ibsMunicipalRate: "",
                excludeIss: true,
                excludePisCofins: false,
                addsToNoteTotal: false,
                legalBasis: "",
                source: "",
              }}
              label="Salvar alíquota"
              onSave={async (input) => {
                await api.createTaxRate(input);
                changed();
              }}
            >
              <RuleFields classification={false} />
            </SupplyForm>
          ) : (
            <SupplyForm
              schema={classSchema}
              defaults={{
                cst: "",
                classCode: "",
                description: "",
                cbsReduction: "",
                ibsStateReduction: "",
                ibsMunicipalReduction: "",
                nbsCodes: "",
                validFrom: "",
                validTo: "",
                legalBasis: "",
              }}
              label="Salvar classificação"
              onSave={async (input) => {
                await api.createTaxClassification(input);
                changed();
              }}
            >
              <RuleFields classification />
            </SupplyForm>
          )}
          <Button variant="outline" onClick={() => setDialog(null)}>
            Cancelar
          </Button>
        </Modal>
      )}
    </div>
  );
}
