"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FormProvider, useForm, useFormContext, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { CertificateCard } from "./certificate";
import { NationalSettingsFields, nationalDefaults } from "./national-settings";
import { DescriptionSettings } from "./description-settings";
import { TaxRules } from "./tax-rules";
import { Digits, Help, Stamp, ToggleField, decimal, validPercent } from "./config-controls";
import {
  tabs,
  sharedTabs,
  DiagnosticIndicator,
  DiagnosticDetails,
  diagnosticCount,
  DpsPanel,
  FiscalHistory,
  type Tab,
} from "./config-panels";
import {
  FiscalPage,
  useFiscal,
  useLoad,
  LoadState,
  Section,
  Result,
  Field,
  Modal,
  SupplyError,
  dateTime,
} from "./shared";
const settingsSchema = z.preprocess((value) => {
  const input = { ...(value as Record<string, unknown>) };
  for (const key of ["municipalRegistration", "municipalityCode", "serviceCode", "serviceDescription"])
    if (typeof input[key] === "string" && !input[key].trim()) input[key] = null;
  for (const key of ["issRate", "cbsRate", "ibsRate"])
    if (typeof input[key] === "string") input[key] = input[key].replace(",", ".");
  if (input.national && typeof input.national === "object") {
    const n = { ...(input.national as Record<string, unknown>) };
    const nullable = (value: unknown) => (typeof value === "string" && !value.trim() ? null : value);
    n.nbsCode = nullable(n.nbsCode);
    n.dpsSeries = nullable(n.dpsSeries);
    n.dpsNextNumber = n.dpsNextNumber === "" ? null : Number(n.dpsNextNumber);
    n.ibsCbs = Object.fromEntries(
      Object.entries(n.ibsCbs as Record<string, unknown>).map(([key, value]) => [key, nullable(value)]),
    );
    const taxes = Object.entries(n.approximateTaxes as Record<string, unknown>);
    n.approximateTaxes = taxes.every(([, value]) => nullable(value) === null)
      ? null
      : Object.fromEntries(
          taxes.map(([key, value]) => [key, typeof value === "string" ? value.replace(",", ".") : value]),
        );
    input.national = n;
  }
  if (input.establishment && typeof input.establishment === "object") {
    const e = { ...(input.establishment as Record<string, unknown>) };
    for (const key of ["cnae", "municipalTaxCode", "incidenceMunicipalityCode"]) if (e[key] === "") e[key] = null;
    e.applicationWaitMinutes = e.applicationWaitMinutes === "" ? NaN : Number(e.applicationWaitMinutes);
    input.establishment = e;
  }
  return input;
}, C.FiscalSettingsUpdateRequestSchema);
const subscribe = (fn: () => void) => {
  window.addEventListener("popstate", fn);
  window.addEventListener("fiscal-location", fn);
  return () => {
    window.removeEventListener("popstate", fn);
    window.removeEventListener("fiscal-location", fn);
  };
};
function navigate(tab: Tab, id: string, replace = false) {
  const params = new URLSearchParams({ aba: tab, cnpj: id });
  window.history[replace ? "replaceState" : "pushState"](null, "", `?${params}`);
  window.dispatchEvent(new Event("fiscal-location"));
}
export function FiscalSettingsPage() {
  return (
    <FiscalPage title="Configuração fiscal" settings>
      <Settings />
    </FiscalPage>
  );
}
function Settings() {
  const { api, timezone } = useFiscal();
  const state = useLoad(useCallback(() => api.settings(), [api]));
  const diagnostics = useLoad(useCallback(() => api.diagnostics(), [api]));
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => "",
  );
  const query = new URLSearchParams(search);
  const requestedId = query.get("cnpj");
  const [selected, setSelected] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const dirty = useRef({ settings: false, description: false });
  const onSettingsDirty = useCallback((value: boolean) => {
    dirty.current.settings = value;
  }, []);
  const onDescriptionDirty = useCallback((value: boolean) => {
    dirty.current.description = value;
  }, []);
  const tab = tabs.find(([id]) => id === query.get("aba"))?.[0] ?? "estabelecimento";
  const [message, setMessage] = useState("");
  const [diagnosticMessage, setDiagnosticMessage] = useState("");
  const [validating, setValidating] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const s =
    state.data?.items.find((i) => i.legalEntityId === selected) ??
    state.data?.items.find((i) => i.legalEntityId === requestedId) ??
    state.data?.items[0];
  // O histórico do navegador pode trocar o CNPJ; mantenha o rascunho até a confirmação.
  useEffect(() => {
    if (!s) return;
    if (!selectedRef.current) selectedRef.current = s.legalEntityId;
    if (
      requestedId &&
      requestedId !== selectedRef.current &&
      state.data?.items.some((i) => i.legalEntityId === requestedId)
    ) {
      if (dirty.current.settings || dirty.current.description) {
        setPending(requestedId);
        navigate(tab, selectedRef.current, true);
      } else {
        selectedRef.current = requestedId;
        setSelected(requestedId);
      }
    }
  }, [requestedId, s, state.data, tab]);
  const reloadDiagnostics = diagnostics.reload;
  const changed = useCallback(() => {
    reloadDiagnostics();
    setRevision((v) => v + 1);
  }, [reloadDiagnostics]);
  function select(id: string) {
    if (!s || id === s.legalEntityId) return;
    if (dirty.current.settings || dirty.current.description) setPending(id);
    else choose(id);
  }
  function choose(id: string) {
    dirty.current = { settings: false, description: false };
    selectedRef.current = id;
    setSelected(id);
    setPending(null);
    setMessage("");
    navigate(tab, id);
  }
  return (
    <>
      <Section title="Diagnóstico da configuração fiscal">
        <LoadState state={diagnostics} />
        <SupplyError error={diagnosticError} />
        <ul className="divide-y">
          {diagnostics.data?.items.map((item) => (
            <li key={item.legalEntityId} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold">{item.corporateName}</p>
                  <p className="text-sm">{C.formatCnpj(item.cnpj)}</p>
                </div>
                <DiagnosticIndicator status={item.status} />
              </div>
              <p className="text-sm">
                {diagnosticCount(item)} · Conferido em {dateTime(diagnostics.data!.checkedAt, timezone)}
              </p>
            </li>
          ))}
        </ul>
        <Button
          variant="outline"
          disabled={validating || diagnostics.loading}
          onClick={async () => {
            setValidating(true);
            setDiagnosticError(undefined);
            try {
              const result = await api.diagnostics();
              setDiagnosticMessage(
                result.items
                  .map((i) => `Conferência concluída: ${diagnosticCount(i)} em ${C.formatCnpj(i.cnpj)}.`)
                  .join(" "),
              );
              diagnostics.reload();
            } catch (e) {
              setDiagnosticError(e);
            } finally {
              setValidating(false);
            }
          }}
        >
          Validar configuração fiscal
        </Button>
        <p role="status">{diagnosticMessage}</p>
      </Section>
      <LoadState state={state} />
      <Result focusKey={message}>{message}</Result>
      {state.data?.items.length === 0 && <p>Nenhum CNPJ cadastrado na rede.</p>}
      {s && (
        <Section title={s.corporateName}>
          {state.data!.items.length > 1 ? (
            <label className="block space-y-2">
              <span className="font-medium">CNPJ da configuração</span>
              <select
                className="w-full min-w-0 rounded-lg border bg-background p-3"
                value={s.legalEntityId}
                onChange={(e) => select(e.target.value)}
              >
                {state.data!.items.map((i) => (
                  <option key={i.legalEntityId} value={i.legalEntityId}>
                    {i.corporateName} · {C.formatCnpj(i.cnpj)} ·{" "}
                    {
                      C.FISCAL_DIAGNOSTIC_STATUS_LABELS[
                        diagnostics.data?.items.find((d) => d.legalEntityId === i.legalEntityId)?.status ?? "disabled"
                      ]
                    }
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>{C.formatCnpj(s.cnpj)}</p>
          )}
          <EntitySettings
            key={s.legalEntityId}
            s={s}
            tab={tab}
            openTab={(t) => navigate(t, s.legalEntityId)}
            diagnostic={diagnostics.data?.items.find((d) => d.legalEntityId === s.legalEntityId)}
            revision={revision}
            onSettingsDirty={onSettingsDirty}
            onDescriptionDirty={onDescriptionDirty}
            onChanged={changed}
            onReload={state.reload}
            onMessage={setMessage}
          />
        </Section>
      )}
      {pending && (
        <Modal
          title="Descartar alterações não salvas?"
          description="Você alterou a configuração deste CNPJ. Ao trocar, as alterações não salvas serão descartadas."
          onClose={() => setPending(null)}
        >
          <Button onClick={() => choose(pending)}>Descartar e trocar CNPJ</Button>
          <Button variant="outline" onClick={() => setPending(null)}>
            Continuar editando
          </Button>
        </Modal>
      )}
    </>
  );
}
function fieldTab(path: string): Tab {
  if (path.startsWith("national.approximateTaxes")) return "ibpt";
  if (path.startsWith("national.dps")) return "dps";
  if (path.startsWith("national") || path.startsWith("service")) return "nfse";
  if (path === "issRate" || path === "establishment.issWithheld" || path === "establishment.municipalTaxCode")
    return "iss";
  if (path === "cbsRate" || path === "ibsRate") return "ibs-cbs";
  if (path === "establishment.issuerChannel") return "integracoes";
  return "estabelecimento";
}
function EntitySettings({
  s,
  tab,
  openTab,
  diagnostic,
  revision,
  onSettingsDirty,
  onDescriptionDirty,
  onChanged,
  onReload,
  onMessage,
}: {
  s: C.FiscalSettings;
  tab: Tab;
  openTab: (t: Tab) => void;
  diagnostic?: C.FiscalDiagnostics["items"][number];
  revision: number;
  onSettingsDirty: (v: boolean) => void;
  onDescriptionDirty: (v: boolean) => void;
  onChanged: () => void;
  onReload: () => void;
  onMessage: (v: string) => void;
}) {
  const { api } = useFiscal();
  const form = useForm<FieldValues>({
    defaultValues: {
      ...s,
      issRate: s.issRate.replace(".", ","),
      cbsRate: s.cbsRate.replace(".", ","),
      ibsRate: s.ibsRate.replace(".", ","),
      national: nationalDefaults(s.national),
      establishment: s.establishment ?? C.FiscalEstablishmentUpdateSchema.parse({}),
    },
  });
  const [upload, setUpload] = useState(false),
    [error, setError] = useState<unknown>();
  const [issues, setIssues] = useState<{ path: string; message: string }[]>([]);
  const latch = useRef(false);
  const { isDirty, isSubmitting } = form.formState;
  const loadedVersion = useRef(s.version);
  useEffect(() => {
    if (loadedVersion.current !== s.version) {
      form.reset({
        ...s,
        issRate: s.issRate.replace(".", ","),
        cbsRate: s.cbsRate.replace(".", ","),
        ibsRate: s.ibsRate.replace(".", ","),
        national: nationalDefaults(s.national),
        establishment: s.establishment ?? C.FiscalEstablishmentUpdateSchema.parse({}),
      });
      loadedVersion.current = s.version;
    }
  }, [s, form]);
  useEffect(() => {
    onSettingsDirty(isDirty);
  }, [isDirty, onSettingsDirty]);
  function showIssues(next: { path: string; message: string }[], focus: boolean) {
    setIssues(next);
    for (const i of next) form.setError(i.path || "root", { message: i.message });
    if (focus && next[0]) {
      const first = [...next].sort(
        (a, b) => tabs.findIndex(([t]) => t === fieldTab(a.path)) - tabs.findIndex(([t]) => t === fieldTab(b.path)),
      )[0]!;
      openTab(fieldTab(first.path));
      requestAnimationFrame(() => form.setFocus(first.path));
    }
  }
  async function save(values: FieldValues) {
    if (latch.current) return;
    latch.current = true;
    form.clearErrors();
    setError(undefined);
    setIssues([]);
    try {
      const parsed = settingsSchema.safeParse(values);
      if (!parsed.success) {
        showIssues(
          parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          true,
        );
        return;
      }
      await api.updateSettings(s.legalEntityId, parsed.data);
      onSettingsDirty(false);
      onMessage(`Configuração de ${C.formatCnpj(s.cnpj)} salva.`);
      onReload();
      onChanged();
    } catch (e) {
      if (e instanceof ProblemError && e.code === "resource.version_conflict") {
        onMessage(
          "A configuração foi alterada por outra pessoa. Recarregando os dados atuais; revise antes de salvar novamente.",
        );
        onSettingsDirty(false);
        onReload();
      } else {
        setError(e);
        showIssues(problemFieldErrors(e), true);
      }
    } finally {
      latch.current = false;
    }
  }
  const validateChanges = () => {
    const parsed = settingsSchema.safeParse(form.getValues());
    form.clearErrors();
    showIssues(
      parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      false,
    );
  };
  return (
    <FormProvider {...form}>
      <Stamp updated={s.updated} />
      <Tabs value={tab} onValueChange={(t) => openTab(t as Tab)} className="min-w-0">
        <div className="min-w-0 max-w-full overflow-x-auto py-2">
          <TabsList aria-label="Configuração por CNPJ" className="h-auto! min-w-max justify-start">
            {tabs.map(([id, label], i) => {
              const count = issues.filter((e) => fieldTab(e.path) === id).length;
              return (
                <TabsTrigger key={id} value={id} className="shrink-0 px-3 py-2">
                  <span>
                    {i + 1}. {label}
                    {count > 0 && (
                      <span className="ml-2 text-danger">
                        ({count} {count === 1 ? "erro" : "erros"})
                      </span>
                    )}
                  </span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>
        <form
          method="post"
          id="fiscal-settings"
          noValidate
          onSubmit={(event) => {
            void form.handleSubmit(save)(event);
          }}
          onChange={validateChanges}
          className="min-w-0 space-y-5"
        >
          <SupplyError error={error} />
          {sharedTabs.map((id) => (
            <TabsContent
              key={id}
              value={id}
              forceMount
              hidden={tab !== id}
              className="space-y-5 min-w-0 data-[state=inactive]:hidden"
            >
              <fieldset disabled={isSubmitting} className="space-y-4 min-w-0">
                <SettingsFields
                  tab={id}
                  s={s}
                  revision={revision}
                  onUpload={() => {
                    openTab("certificado");
                    setUpload(true);
                  }}
                />
              </fieldset>
            </TabsContent>
          ))}
          {sharedTabs.includes(tab) && (
            <div className="sticky bottom-0 z-10 border-t bg-background py-4">
              <Button type="submit" disabled={isSubmitting}>
                Salvar configuração
              </Button>
              {isDirty && <span className="ml-3 text-sm text-muted-foreground">Alterações não salvas</span>}
            </div>
          )}
        </form>
        <TabsContent value="certificado">
          <CertificateCard
            legalEntityId={s.legalEntityId}
            open={upload}
            onOpen={() => setUpload(true)}
            onClose={() => setUpload(false)}
            onChanged={() => {
              onReload();
              onChanged();
            }}
          />
        </TabsContent>
        <TabsContent value="descricao" forceMount hidden={tab !== "descricao"} className="data-[state=inactive]:hidden">
          <DescriptionSettings id={s.legalEntityId} onChanged={onChanged} onDirty={onDescriptionDirty} />
        </TabsContent>
        <TabsContent value="ibs-cbs">
          <TaxRules onChanged={onChanged} />
        </TabsContent>
        <TabsContent value="diagnostico">
          <DiagnosticDetails item={diagnostic} openTab={openTab} />
        </TabsContent>
        <TabsContent value="historico">
          <FiscalHistory id={s.legalEntityId} />
        </TabsContent>
      </Tabs>
    </FormProvider>
  );
}
const waitHelp =
  "0 = a nota sai no pagamento, como hoje. Com minutos, a nota da dose para aplicar na hora espera a aplicação para sair com o lote. Pacote e aplicação futura saem no pagamento, sem lote.";
function SettingsFields({
  tab,
  s,
  revision,
  onUpload,
}: {
  tab: Tab;
  s: C.FiscalSettings;
  revision: number;
  onUpload: () => void;
}) {
  const { watch, getFieldState, formState } = useFormContext();
  const iss = watch("issRate"),
    taxes = watch("national.approximateTaxes"),
    environment = watch("national.environment");
  const nature = watch("establishment.operationNature"),
    incidence = watch("establishment.incidenceMunicipalityCode"),
    municipality = watch("municipalityCode");
  const taxError = getFieldState("national.approximateTaxes", formState).error?.message;
  switch (tab) {
    case "estabelecimento":
      return (
        <>
          <ToggleField name="enabled" label="Emitir nota automaticamente quando a venda for paga" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="municipalRegistration" label="Inscrição municipal" />
            <Digits name="municipalityCode" label="Código IBGE do município" length={7} />
            <Field name="taxRegime" label="Regime tributário" options={C.FISCAL_TAX_REGIME_LABELS} />
            <Digits name="establishment.cnae" label="CNAE" length={7} cnae />
            <Field
              name="establishment.operationNature"
              label="Natureza da operação"
              options={C.FISCAL_OPERATION_NATURE_LABELS}
            />
            <Digits
              name="establishment.incidenceMunicipalityCode"
              label="Município de incidência (IBGE)"
              length={7}
              help="Vazio = município do CNPJ."
            />
          </div>
          {(nature !== "taxable" || (incidence && incidence !== municipality)) && (
            <p role="status" className="rounded-lg border p-3">
              A emissão automática atende só a operação tributável no município do CNPJ.
            </p>
          )}
          <Field
            name="establishment.applicationWaitMinutes"
            label="Esperar a aplicação antes de emitir"
            type="number"
            help={`De 0 a ${C.FISCAL_APPLICATION_WAIT_MAX_MINUTES.toLocaleString("pt-BR")} minutos.`}
          />
          <p className="text-sm text-muted-foreground">{waitHelp}</p>
        </>
      );
    case "nfse":
      return <NationalSettingsFields certificateConfigured={s.certificateConfigured} onUpload={onUpload} />;
    case "iss":
      return (
        <>
          <Field name="issRate" label="ISS (%)" format={(v) => v.replace(".", ",")} help="De 0 a 5%, com vírgula." />
          <ToggleField name="establishment.issWithheld" label="ISS retido pelo tomador quando for empresa" />
          <Digits name="establishment.municipalTaxCode" label="Código de tributação municipal (cTribMun)" length={3} />
          <Help text="Quando o município pede. Confirme com o contador." />
          <p role="status">
            {validPercent(iss, 5)
              ? `Numa nota de R$ 580,00, o ISS é ${C.formatFiscalMoney(C.fiscalIssCents(58000n, decimal(iss)))}`
              : "Informe uma alíquota válida para simular o ISS."}
          </p>
        </>
      );
    case "ibpt":
      return (
        <>
          <fieldset aria-describedby={taxError ? "tax-group-error" : undefined} className="space-y-3">
            <legend className="font-medium">Tributos aproximados (%)</legend>
            {taxError && (
              <p id="tax-group-error" role="alert" className="text-danger">
                {taxError}
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                name="national.approximateTaxes.federal"
                label="Federal (%)"
                required={environment !== "disabled"}
              />
              <Field
                name="national.approximateTaxes.state"
                label="Estadual (%)"
                required={environment !== "disabled"}
              />
              <Field
                name="national.approximateTaxes.municipal"
                label="Municipal (%)"
                required={environment !== "disabled"}
              />
            </div>
          </fieldset>
          <p className="rounded-lg bg-muted/40 p-4">
            {taxes &&
            [taxes.federal, taxes.state, taxes.municipal].every((v) => validPercent(v) && Number(decimal(v)) > 0)
              ? C.approximateTaxesText(58000n, {
                  federal: decimal(taxes.federal),
                  state: decimal(taxes.state),
                  municipal: decimal(taxes.municipal),
                  source: "tabela informada pelo administrador",
                  version: null,
                })
              : "Informe os percentuais da tabela vigente para visualizar o texto."}
          </p>
          <p>A consulta automática ao IBPT (token, atualização e importação do CSV) chega na próxima etapa.</p>
          <p>Até lá, use os percentuais da tabela vigente do IBPT para o serviço.</p>
          <p className="font-medium">Não use percentual inventado nem zero.</p>
        </>
      );
    case "dps":
      return (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Digits
              name="national.dpsSeries"
              label="Série da DPS"
              length={5}
              required={environment !== "disabled"}
              help="De 1 a 5 dígitos, do aplicativo próprio; confirmada no primeiro envio."
            />
            <Digits
              name="national.dpsNextNumber"
              label="Próximo número da DPS"
              length={15}
              help="Só avança. Use para continuar a numeração de outro emissor."
            />
          </div>
          <p>
            O aplicativo próprio usa as séries 1 a 49999. O número só avança: um valor menor que o atual é ignorado.
          </p>
          <DpsPanel id={s.legalEntityId} revision={revision} />
        </>
      );
    case "integracoes":
      return (
        <>
          <Field name="establishment.issuerChannel" label="Canal de emissão" options={C.FISCAL_ISSUER_CHANNEL_LABELS} />
          {watch("establishment.issuerChannel") === "municipal_system" && (
            <p role="status" className="rounded-lg border p-4">
              Sem integração: a emissão automática não sai por este canal. Emita pelo sistema da prefeitura (GISS Online
              em Maceió) até a integração.
            </p>
          )}
          <h3 className="font-semibold">Situação do emissor nacional</h3>
          <p>{C.FISCAL_NATIONAL_ENVIRONMENT_LABELS[environment as C.FiscalNationalEnvironment]}</p>
          <p>
            Certificado:{" "}
            {s.certificateExpiresAt
              ? `válido até ${C.formatFiscalDate(s.certificateExpiresAt)}`
              : s.certificateConfigured
                ? "Configurado"
                : "Não configurado"}
          </p>
          <p>Produção travada no servidor. A tentativa de ativar produção está sujeita à recusa da API.</p>
        </>
      );
    default:
      return null;
  }
}
