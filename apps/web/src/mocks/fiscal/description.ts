// Referência: M13, ADR-0049.
//
// API fictícia das funções 0.60.0 do fiscal: a descrição automática por CNPJ, a numeração da DPS, as regras do
// IBS/CBS por vigência, a prévia (sem valor fiscal), o retrato da nota e o diagnóstico. Usa o mesmo motor da API
// (`buildFiscalDescription`, `computeIbsCbs` e `approximateTaxesText`, de `@sl/contracts`) e só dados fictícios.
//
// Simplificações (a API real faz mais): fora da nota por dose, as doses do mock nunca têm a aplicação registrada (a
// linha diz que o lote será registrado na aplicação) e o diagnóstico não confere a numeração contra as notas antigas.
import * as C from "@sl/contracts";
import type { FiscalData } from "@/features/fiscal/data";
import { clone, fail, find, getCommerceStore, id, now, parse, stamp, unit, version } from "@/mocks/commerce/store";

import { type FiscalIbptStore, ibptApproximateRates, ibptSituation } from "@/mocks/fiscal/ibpt";
import { currentApplication } from "@/mocks/commerce/advances";
import { doseToNote, type FiscalSaleNotesStore, packageTiming, saleNoteAmount } from "@/mocks/fiscal/sale-notes";

type Snapshot = NonNullable<C.FiscalDocumentContent["snapshot"]>;

/** O pedaço do estado do mock fiscal que estas funções usam (fica em `FiscalStore`). */
export interface FiscalDescriptionStore extends FiscalIbptStore, FiscalSaleNotesStore {
  certificates: Record<string, C.FiscalCertificate>;
  descriptions: Record<string, C.FiscalDescriptionConfig>;
  taxRates: C.FiscalTaxRate[];
  taxClassifications: C.FiscalTaxClassification[];
  /** O retrato de cada nota, gravado uma vez quando ela sai da fila (imutável). */
  contents: Record<string, Snapshot>;
  /** A DPS de cada nota do emissor nacional (série e número reservados uma vez). */
  dps: Record<
    string,
    { environment: C.FiscalDpsEnvironment | null; series: string; number: number; transmittedAt: string }
  >;
  /** O piso sobrevive à troca de série, mesmo antes da primeira reserva. */
  dpsSequences: { legalEntityId: string; environment: C.FiscalDpsEnvironment; series: string; nextNumber: number }[];
}

export type FiscalDescriptionData = Pick<
  FiscalData,
  | "descriptionConfig"
  | "updateDescriptionConfig"
  | "dpsState"
  | "taxRules"
  | "createTaxRate"
  | "revokeTaxRate"
  | "createTaxClassification"
  | "revokeTaxClassification"
  | "preview"
  | "documentContent"
  | "diagnostics"
>;

const today = () => now().slice(0, 10);
const comma = (percent: string) => percent.replace(".", ",");

/** Os padrões da descrição (nada salvo ainda): dados do paciente desligados (LGPD). */
export function defaultDescriptionConfig(legalEntityId: string): C.FiscalDescriptionConfig {
  return {
    legalEntityId,
    noteTemplate: C.FISCAL_DEFAULT_NOTE_TEMPLATE,
    itemTemplate: C.FISCAL_DEFAULT_ITEM_TEMPLATE,
    fields: [...C.FISCAL_DESCRIPTION_DEFAULT_FIELDS],
    groupItems: true,
    isDefault: true,
    version: 0,
    updated: null,
  };
}

function inForce(row: { validFrom: string; validTo: string | null; revoked: unknown }, day: string) {
  return !row.revoked && row.validFrom <= day && (row.validTo === null || row.validTo >= day);
}

function overlaps(a: { validFrom: string; validTo: string | null }, b: { validFrom: string; validTo: string | null }) {
  return a.validFrom <= (b.validTo ?? "9999-12-31") && b.validFrom <= (a.validTo ?? "9999-12-31");
}

/** A alíquota e a classificação vigentes no dia (a do município ganha da geral), como a API. */
export function taxRulesFor(store: FiscalDescriptionStore, day: string, settings: C.FiscalSettings) {
  const rates = store.taxRates.filter((r) => inForce(r, day));
  const rate =
    rates.find((r) => r.municipalityCode && r.municipalityCode === settings.municipalityCode) ??
    rates.find((r) => r.municipalityCode === null) ??
    null;
  const classCode = settings.national?.ibsCbs.classCode ?? null;
  const classification =
    (classCode && store.taxClassifications.find((c) => c.classCode === classCode && inForce(c, day))) || null;
  return { rate, classification };
}

export function noteTaxes(
  store: FiscalDescriptionStore,
  settings: C.FiscalSettings,
  amountCents: bigint,
  competence = today(),
): C.FiscalNoteTaxes {
  const issCents = C.fiscalIssCents(amountCents, settings.issRate);
  const { rate, classification } = taxRulesFor(store, competence, settings);
  let ibsCbs: C.FiscalNoteTaxes["ibsCbs"] = null;
  if (rate && classification) {
    const r = C.computeIbsCbs({
      serviceCents: amountCents,
      unconditionalDiscountCents: 0n,
      issCents,
      pisCofinsCents: 0n,
      excludeIss: rate.excludeIss,
      excludePisCofins: rate.excludePisCofins,
      nominal: { cbs: rate.cbsRate, ibsState: rate.ibsStateRate, ibsMunicipal: rate.ibsMunicipalRate },
      reduction: {
        cbs: classification.cbsReduction,
        ibsState: classification.ibsStateReduction,
        ibsMunicipal: classification.ibsMunicipalReduction,
      },
    });
    const part = (t: C.IbsCbsTax) => ({
      nominalRate: t.nominalRate,
      reduction: t.reduction,
      effectiveRate: t.effectiveRate,
      amount: C.centsToMoney(t.amountCents),
    });
    ibsCbs = {
      base: C.centsToMoney(r.baseCents),
      cbs: part(r.cbs),
      ibsState: part(r.ibsState),
      ibsMunicipal: part(r.ibsMunicipal),
      total: C.centsToMoney(r.totalCents),
      cst: classification.cst,
      classCode: classification.classCode,
      legalBasis: `${classification.legalBasis} | ${rate.legalBasis}`,
    };
  }
  const approx = ibptApproximateRates(store, settings);
  const approxCents = approx ? C.approximateTaxesCents(amountCents, approx) : null;
  return {
    competence,
    iss: {
      base: C.centsToMoney(amountCents),
      rate: settings.issRate,
      amount: C.centsToMoney(issCents),
      withheld: settings.establishment?.issWithheld ?? false,
    },
    ibsCbs,
    approximate:
      approx && approxCents
        ? {
            federalRate: approx.federal,
            stateRate: approx.state,
            municipalRate: approx.municipal,
            federal: C.centsToMoney(approxCents.federal),
            state: C.centsToMoney(approxCents.state),
            municipal: C.centsToMoney(approxCents.municipal),
            source: approx.source,
            version: approx.version,
          }
        : null,
  };
}

/** O que a nota cobre: a venda inteira, só o que não é pacote ou uma dose aplicada (ADR-0055 §4). */
interface NoteScope {
  readonly withoutPackages?: boolean;
  readonly dose?: C.FiscalDocument["dose"];
}
const scopeOf = (store: FiscalDescriptionStore, sale: MockSale, dose: NoteScope["dose"]): NoteScope => ({
  dose,
  withoutPackages: packageTiming(store, sale) === "application",
});

/** As entradas da descrição: uma por item vigente, antes da aplicação (sem lote no mock), ou só a dose da nota. */
function entriesOf(sale: MockSale, amountCents: bigint, scope: NoteScope): C.FiscalDescriptionEntry[] {
  if (scope.dose) {
    const application = currentApplication(scope.dose.entitlementId);
    return [
      {
        kind: "vaccine",
        name: scope.dose.vaccine,
        manufacturer: application?.product.manufacturer ?? null,
        lotNumber: application?.lot.number ?? null,
        expiresOn: application?.lot.expiresOn ?? null,
        applied: application !== null,
        appliedOn: scope.dose.appliedOn,
        quantity: 1,
        unitPriceCents: amountCents,
        discountCents: 0n,
        totalCents: amountCents,
        packageName: sale.items.find((i) => i.itemKind === "package")?.itemName ?? null,
        patient: null,
      },
    ];
  }
  return sale.items
    .filter((item) => item.quantity - item.cancelledQuantity > 0)
    .filter((item) => !scope.withoutPackages || item.itemKind !== "package")
    .map((item) => ({
      kind: item.itemKind === "service" ? "service" : "vaccine",
      name: item.itemName,
      manufacturer: null,
      lotNumber: null,
      expiresOn: null,
      applied: false,
      appliedOn: null,
      quantity: item.quantity - item.cancelledQuantity,
      unitPriceCents: C.moneyToCents(item.listPrice),
      discountCents: C.moneyToCents(item.discountAmount),
      totalCents: C.moneyToCents(item.total),
      packageName: item.itemKind === "package" ? item.itemName : null,
      patient: item.beneficiary ? { name: item.beneficiary.name, cpf: null, birthDate: null } : null,
    }));
}

type MockSale = ReturnType<typeof getCommerceStore>["sales"][number];

/** A descrição de uma venda com a configuração do CNPJ, como a API monta (a prévia mascara o CPF). */
function describeSale(
  store: FiscalDescriptionStore,
  settings: C.FiscalSettings,
  sale: MockSale,
  amountCents: bigint,
  maskPersonalData: boolean,
  scope: NoteScope = {},
): C.FiscalDescriptionResult {
  const desc = store.descriptions[settings.legalEntityId] ?? defaultDescriptionConfig(settings.legalEntityId);
  const approx = ibptApproximateRates(store, settings);
  return C.buildFiscalDescription({
    settings: {
      serviceDescription: settings.serviceDescription ?? C.FISCAL_DEFAULT_SERVICE_DESCRIPTION,
      noteTemplate: desc.noteTemplate,
      itemTemplate: desc.itemTemplate,
      fields: desc.fields,
      groupItems: desc.groupItems,
    },
    entries: entriesOf(sale, amountCents, scope),
    expectedTotalCents: amountCents,
    additionalInfo: approx ? C.approximateTaxesText(amountCents, approx) : null,
    maskPersonalData,
  });
}

function lineOf(line: C.FiscalDescriptionLine): C.FiscalNoteLine {
  return {
    number: line.number,
    kind: line.kind,
    name: line.name,
    manufacturer: line.manufacturer,
    lotNumber: line.lotNumber,
    expiresOn: line.expiresOn,
    applied: line.applied,
    appliedOn: line.appliedOn,
    packageName: line.packageName,
    quantity: line.quantity,
    unitPrice: C.centsToMoney(line.unitPriceCents),
    discount: C.centsToMoney(line.discountCents),
    total: C.centsToMoney(line.totalCents),
  };
}

export function createFiscalDescriptionMock(
  session: C.SessionContext,
  db: () => FiscalDescriptionStore,
): FiscalDescriptionData {
  function allow(permission: C.PermissionCode, network = false) {
    if (!(network ? session.networkPermissions : session.permissions).includes(permission)) fail("access.forbidden");
  }
  function settingsOf(legalEntityId: string) {
    return db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
  }
  function descriptionOf(legalEntityId: string) {
    return db().descriptions[legalEntityId] ?? defaultDescriptionConfig(legalEntityId);
  }

  return {
    descriptionConfig: async (legalEntityId) => {
      allow("fiscal.settings.manage", true);
      settingsOf(legalEntityId);
      return parse(C.FiscalDescriptionConfigSchema, clone(descriptionOf(legalEntityId)));
    },
    updateDescriptionConfig: async (legalEntityId, input) => {
      allow("fiscal.settings.manage", true);
      settingsOf(legalEntityId);
      const value = parse(C.FiscalDescriptionConfigUpdateSchema, input);
      const current = descriptionOf(legalEntityId);
      version(current, value);
      const row: C.FiscalDescriptionConfig = {
        legalEntityId,
        noteTemplate: value.noteTemplate,
        itemTemplate: value.itemTemplate,
        fields: value.fields,
        groupItems: value.groupItems,
        isDefault: false,
        version: current.version + 1,
        updated: stamp(session),
      };
      db().descriptions[legalEntityId] = row;
      return parse(C.FiscalDescriptionConfigSchema, clone(row));
    },
    dpsState: async (legalEntityId) => {
      allow("fiscal.settings.manage", true);
      const settings = settingsOf(legalEntityId);
      const national = settings.national;
      const docs = db().documents.filter((d) => d.legalEntity.id === legalEntityId && db().dps[d.id]);
      const history = docs
        .map((d) => ({ d, dps: db().dps[d.id]! }))
        .sort((a, b) => b.dps.transmittedAt.localeCompare(a.dps.transmittedAt))
        .map(({ d, dps }) => ({
          documentId: d.id,
          environment: dps.environment,
          series: dps.series,
          dpsNumber: dps.number,
          status: d.status,
          nfseNumber: d.number,
          transmittedAt: dps.transmittedAt,
          issuedAt: d.issuedAt,
        }));
      const rows = db()
        .dpsSequences.filter((s) => s.legalEntityId === legalEntityId)
        .sort((a, b) => a.environment.localeCompare(b.environment) || Number(a.series) - Number(b.series));
      const sequences = rows.map(({ environment, series, nextNumber }) => {
        const mine = history.filter((h) => h.environment === environment && C.canonicalDpsSeries(h.series) === series);
        const lastUsed = mine.reduce<number | null>((m, h) => (m === null || h.dpsNumber > m ? h.dpsNumber : m), null);
        const current = national?.environment === environment && national.dpsSeries === series;
        const authorized = mine.filter((h) => h.nfseNumber && h.issuedAt).sort((a, b) => b.dpsNumber - a.dpsNumber)[0];
        return {
          environment,
          series,
          nextNumber,
          lastUsedNumber: lastUsed,
          lastAuthorized: authorized
            ? { dpsNumber: authorized.dpsNumber, nfseNumber: authorized.nfseNumber!, issuedAt: authorized.issuedAt! }
            : null,
          lastTransmissionAt: mine[0]?.transmittedAt ?? null,
          current,
        };
      });
      return parse(C.FiscalDpsStateSchema, {
        legalEntityId,
        environment: national?.environment ?? "disabled",
        sequences,
        history: history.slice(0, 30),
      });
    },
    taxRules: async () => {
      allow("fiscal.settings.manage", true);
      return parse(C.FiscalTaxRulesSchema, clone({ rates: db().taxRates, classifications: db().taxClassifications }));
    },
    createTaxRate: async (input) => {
      allow("fiscal.settings.manage", true);
      const value = parse(C.FiscalTaxRateCreateSchema, input);
      if (db().taxRates.some((r) => !r.revoked && r.municipalityCode === value.municipalityCode && overlaps(r, value)))
        fail("fiscal.tax_rule_overlap");
      const row = parse(C.FiscalTaxRateSchema, {
        ...value,
        id: id(),
        cbsRate: Number(value.cbsRate).toFixed(2),
        ibsStateRate: Number(value.ibsStateRate).toFixed(2),
        ibsMunicipalRate: Number(value.ibsMunicipalRate).toFixed(2),
        created: stamp(session),
        revoked: null,
      });
      db().taxRates.push(row);
      return clone(row);
    },
    revokeTaxRate: async (rateId, input) => {
      allow("fiscal.settings.manage", true);
      const { reason } = parse(C.FiscalTaxRevokeSchema, input);
      const row = find(db().taxRates, rateId);
      if (row.revoked) fail("fiscal.tax_rule_revoked");
      row.revoked = { ...stamp(session), reason };
      return parse(C.FiscalTaxRateSchema, clone(row));
    },
    createTaxClassification: async (input) => {
      allow("fiscal.settings.manage", true);
      const value = parse(C.FiscalTaxClassificationCreateSchema, input);
      if (db().taxClassifications.some((c) => !c.revoked && c.classCode === value.classCode && overlaps(c, value)))
        fail("fiscal.tax_rule_overlap");
      const row = parse(C.FiscalTaxClassificationSchema, {
        ...value,
        id: id(),
        cbsReduction: Number(value.cbsReduction).toFixed(2),
        ibsStateReduction: Number(value.ibsStateReduction).toFixed(2),
        ibsMunicipalReduction: Number(value.ibsMunicipalReduction).toFixed(2),
        created: stamp(session),
        revoked: null,
      });
      db().taxClassifications.push(row);
      return clone(row);
    },
    revokeTaxClassification: async (classificationId, input) => {
      allow("fiscal.settings.manage", true);
      const { reason } = parse(C.FiscalTaxRevokeSchema, input);
      const row = find(db().taxClassifications, classificationId);
      if (row.revoked) fail("fiscal.tax_rule_revoked");
      row.revoked = { ...stamp(session), reason };
      return parse(C.FiscalTaxClassificationSchema, clone(row));
    },
    preview: async (input) => {
      allow("fiscal.read");
      const { saleId, entitlementId } = parse(C.FiscalPreviewRequestSchema, input);
      const sale = find(getCommerceStore(session).sales, saleId);
      unit(session, sale.unitId, "fiscal.read", false);
      if (sale.status !== "confirmed") fail("fiscal.preview_unavailable");
      const settings = settingsOf(sale.legalEntityId);
      const dose = entitlementId ? doseToNote(session, db(), sale, entitlementId) : null;
      const total = C.moneyToCents(dose?.amount ?? saleNoteAmount(db(), sale));
      const taxes = settings.configured ? noteTaxes(db(), settings, total, dose?.appliedOn) : null;
      const result = describeSale(db(), settings, sale, total, true, scopeOf(db(), sale, dose));
      const issues: C.FiscalIssue[] = [];
      if (!settings.enabled || !settings.serviceCode)
        issues.push({
          level: "error",
          code: "fiscal.not_configured",
          message: "A emissão não está configurada neste CNPJ.",
        });
      if (!result.ok) for (const e of result.errors) issues.push({ level: "error", code: e.code, message: e.message });
      else for (const w of result.warnings) issues.push({ level: "warning", code: "description", message: w });
      if (taxes && !taxes.ibsCbs)
        issues.push({
          level: "warning",
          code: "ibs_cbs_rule_missing",
          message: "Sem alíquota ou classificação do IBS e da CBS vigente para a competência.",
        });
      const existing =
        db().documents.find(
          (d) =>
            d.sale.id === saleId &&
            d.status !== "cancelled" &&
            (d.dose?.entitlementId ?? null) === (entitlementId ?? null),
        ) ?? null;
      const paid = C.saleAcceptsFiscalDocument(sale);
      const national = settings.national;
      const nationalOn = national && national.environment !== "disabled" && national.dpsSeries;
      const gross = dose
        ? total
        : sale.items
            .filter((i) => i.itemKind !== "package" || packageTiming(db(), sale) !== "application")
            .reduce((s, i) => s + C.moneyToCents(i.listPrice) * BigInt(i.quantity - i.cancelledQuantity), 0n);
      return parse(C.FiscalPreviewSchema, {
        preview: true,
        environment: settings.enabled ? (nationalOn ? national.environment : "simulated") : null,
        sale: { id: sale.id, number: sale.number, paid },
        unit: { id: sale.unitId, name: sale.unitName },
        provider: {
          legalEntityId: settings.legalEntityId,
          cnpj: settings.cnpj,
          corporateName: settings.corporateName,
          municipalRegistration: settings.municipalRegistration,
          municipalityCode: settings.municipalityCode,
        },
        taker: sale.company
          ? { kind: "company", name: sale.company.corporateName, document: null }
          : sale.payer
            ? { kind: "person", name: sale.payer.name, document: null }
            : null,
        description: result.ok ? result.description : null,
        additionalInfo: result.ok ? result.additionalInfo : null,
        mode: result.ok ? result.mode : null,
        lines: result.ok ? result.lines.map(lineOf) : [],
        totals: {
          gross: C.centsToMoney(gross),
          discount: C.centsToMoney(gross > total ? gross - total : 0n),
          total: C.centsToMoney(total),
        },
        taxes,
        dps: nationalOn
          ? { environment: national.environment, series: national.dpsSeries, nextNumber: national.dpsNextNumber }
          : null,
        existingDocument: existing ? { id: existing.id, status: existing.status } : null,
        issues,
        canEmit: paid && !existing && !issues.some((i) => i.level === "error"),
      });
    },
    documentContent: async (documentId) => {
      allow("fiscal.read");
      const d = find(db().documents, documentId);
      unit(session, d.unit.id, "fiscal.read", false);
      return parse(C.FiscalDocumentContentSchema, { documentId, snapshot: clone(db().contents[documentId] ?? null) });
    },
    diagnostics: async () => {
      allow("fiscal.settings.manage", true);
      const worst = { disabled: 0, ok: 1, warning: 2, error: 3 } as const;
      const items = db().settings.map((s) => {
        const checks = checksFor(db(), s);
        const status: C.FiscalDiagnosticStatus = !s.enabled
          ? "disabled"
          : checks.reduce<C.FiscalDiagnosticStatus>((w, c) => (worst[c.status] > worst[w] ? c.status : w), "ok");
        return { legalEntityId: s.legalEntityId, cnpj: s.cnpj, corporateName: s.corporateName, status, checks };
      });
      return parse(C.FiscalDiagnosticsSchema, { checkedAt: now(), items });
    },
  };
}

/** Controle de teste: grava o retrato da nota quando ela sai da fila (uma vez; depois não muda). */
export function freezeFiscalContent(
  session: C.SessionContext,
  store: FiscalDescriptionStore,
  document: C.FiscalDocument,
) {
  if (store.contents[document.id]) return;
  const sale = getCommerceStore(session).sales.find((s) => s.id === document.sale.id);
  const settings = store.settings.find((s) => s.legalEntityId === document.legalEntity.id);
  if (!sale || !settings) return;
  const amountCents = C.moneyToCents(document.amount);
  const result = describeSale(store, settings, sale, amountCents, false, scopeOf(store, sale, document.dose));
  if (!result.ok) return;
  store.contents[document.id] = {
    createdAt: now(),
    description: result.description,
    additionalInfo: result.additionalInfo,
    mode: result.mode,
    lines: result.lines.map(lineOf),
    taxes: noteTaxes(store, settings, amountCents, document.dose?.appliedOn ?? undefined),
  };
}

function checksFor(store: FiscalDescriptionStore, s: C.FiscalSettings): C.FiscalDiagnostics["items"][number]["checks"] {
  const out: C.FiscalDiagnostics["items"][number]["checks"] = [];
  const add = (
    check: C.FiscalDiagnosticCheck,
    label: string,
    status: C.FiscalDiagnosticStatus,
    message: string,
    fix: string | null = null,
  ) => out.push({ check, label, status, message, fix: status === "ok" || status === "disabled" ? null : fix });
  const env = s.national?.environment ?? "disabled";
  const national = env !== "disabled";
  const off = (check: C.FiscalDiagnosticCheck, label: string) =>
    add(check, label, "disabled", "Emissor nacional desligado neste CNPJ");

  const cert = store.certificates[s.legalEntityId];
  if (!cert) {
    if (national)
      add(
        "certificate",
        "Certificado digital A1",
        "error",
        "Sem certificado A1",
        "Envie o certificado A1 (.pfx) do CNPJ",
      );
    else off("certificate", "Certificado digital A1");
  } else if (new Date(cert.notAfter).getTime() <= Date.now())
    add("certificate", "Certificado digital A1", "error", "O certificado A1 venceu", "Envie o certificado novo");
  else
    add("certificate", "Certificado digital A1", "ok", `Válido até ${C.formatFiscalDate(cert.notAfter.slice(0, 10))}`);

  if (!s.municipalRegistration)
    add(
      "municipal_registration",
      "Inscrição municipal",
      "error",
      "Sem inscrição municipal",
      "Informe a inscrição municipal do CNPJ",
    );
  else add("municipal_registration", "Inscrição municipal", "ok", "Informada");

  if (s.taxRegime === "simples_nacional")
    add(
      "tax_regime",
      "Regime tributário",
      "error",
      "O emissor ainda não atende o Simples Nacional",
      "Confira o regime",
    );
  else
    add("tax_regime", "Regime tributário", "ok", s.taxRegime === "lucro_presumido" ? "Lucro Presumido" : "Lucro Real");

  if (!s.serviceCode || !/^\d{6}$/.test(s.serviceCode))
    add("service_code", "Código de tributação nacional", "error", "Sem o código de 6 dígitos", "Informe o cTribNac");
  else
    add(
      "service_code",
      "Código de tributação nacional",
      "ok",
      `cTribNac ${s.serviceCode}${s.establishment?.municipalTaxCode ? ` · cTribMun ${s.establishment.municipalTaxCode}` : ""}`,
    );

  const rules = taxRulesFor(store, today(), s);
  const nbs = s.national?.nbsCode ?? null;
  if (!nbs)
    add(
      "nbs",
      "Código NBS",
      national ? "error" : "warning",
      "Sem o código NBS",
      "Informe o NBS do serviço (9 dígitos)",
    );
  else if (
    rules.classification &&
    rules.classification.nbsCodes.length > 0 &&
    !rules.classification.nbsCodes.includes(nbs)
  )
    add(
      "nbs",
      "Código NBS",
      "warning",
      `O NBS ${nbs} não está entre os da classificação ${rules.classification.classCode}`,
      "Confira o NBS ou a classificação tributária com a contabilidade",
    );
  else add("nbs", "Código NBS", "ok", `NBS ${nbs}`);

  if (!national) {
    off("dps_series", "Série da DPS");
    off("dps_numbering", "Numeração da DPS");
  } else if (!s.national?.dpsSeries) {
    add(
      "dps_series",
      "Série da DPS",
      "error",
      "Série ausente ou fora de 1 a 49999 (E0010)",
      "Informe a série do aplicativo próprio",
    );
    add("dps_numbering", "Numeração da DPS", "error", "Sem série, sem numeração", "Informe a série");
  } else {
    add(
      "dps_series",
      "Série da DPS",
      "ok",
      `Série ${s.national.dpsSeries} (${env === "production" ? "produção" : "Produção Restrita"})`,
    );
    add("dps_numbering", "Numeração da DPS", "ok", `Próximo número: ${s.national.dpsNextNumber}`);
  }

  if (Number(s.issRate) === 0)
    add(
      "iss",
      "ISS",
      "warning",
      "Alíquota do ISS zerada",
      "Informe a alíquota do município (confirmada pela contabilidade)",
    );
  else add("iss", "ISS", "ok", `${comma(s.issRate)}%`);

  if (!rules.rate)
    add(
      "ibs_cbs",
      "IBS e CBS",
      "warning",
      "Sem alíquota do IBS e da CBS vigente hoje: a nota usa a alíquota fixa da configuração",
      "Cadastre as alíquotas do período com a fundamentação legal",
    );
  else
    add(
      "ibs_cbs",
      "IBS e CBS",
      "ok",
      `CBS ${comma(rules.rate.cbsRate)}% · IBS UF ${comma(rules.rate.ibsStateRate)}% · IBS Mun ${comma(rules.rate.ibsMunicipalRate)}%`,
    );

  const cst = s.national?.ibsCbs.cst ?? null;
  const classCode = s.national?.ibsCbs.classCode ?? null;
  const classLabel = "Classificação tributária (CST e cClassTrib)";
  if (!cst || !classCode)
    add(
      "tax_classification",
      classLabel,
      national ? "error" : "warning",
      "Sem CST ou cClassTrib",
      "Informe o CST e a classificação na configuração",
    );
  else if (!rules.classification)
    add(
      "tax_classification",
      classLabel,
      "warning",
      `Sem a redução da classificação ${classCode} vigente hoje`,
      "Cadastre a classificação com as reduções e a fundamentação",
    );
  else
    add(
      "tax_classification",
      classLabel,
      "ok",
      `CST ${cst} · cClassTrib ${classCode} · redução ${comma(rules.classification.cbsReduction)}%`,
    );

  const approx = s.national?.approximateTaxes ?? null;
  const approxLabel = "Tributos aproximados (Lei 12.741/2012)";
  const ibpt = ibptSituation(store, s);
  if (ibpt.current)
    add(
      "approximate_taxes",
      approxLabel,
      ibpt.status === "expiring" ? "warning" : "ok",
      `${ibpt.current.source === "manual" ? "Preenchimento manual" : "IBPT"}, versão ${ibpt.current.tableVersion}, vale até ${ibpt.until!.split("-").reverse().join("/")} · Federal ${comma(ibpt.current.federal)}% · Estadual ${comma(ibpt.current.state)}% · Municipal ${comma(ibpt.current.municipal)}%`,
      ibpt.status === "expiring" ? "Atualize a tabela do IBPT antes do vencimento" : undefined,
    );
  else if (approx && (ibpt.enabled || ibpt.status === "expired"))
    add(
      "approximate_taxes",
      approxLabel,
      "warning",
      `${ibpt.status === "expired" ? "A tabela do IBPT venceu" : "Ainda sem a tabela do IBPT"}: a nota usa os percentuais digitados na configuração`,
      "Atualize a tabela do IBPT",
    );
  else if (!approx)
    add(
      "approximate_taxes",
      approxLabel,
      national ? "error" : "warning",
      ibpt.status === "expired"
        ? "A tabela do IBPT venceu e não há outros percentuais"
        : "Sem os percentuais aproximados",
      "Atualize a tabela do IBPT ou informe os percentuais da tabela vigente (federal, estadual e municipal)",
    );
  else if (Number(approx.federal) + Number(approx.state) + Number(approx.municipal) === 0)
    add(
      "approximate_taxes",
      approxLabel,
      "warning",
      "Os percentuais estão zerados",
      "Confira os percentuais da tabela vigente",
    );
  else
    add(
      "approximate_taxes",
      approxLabel,
      "ok",
      `Federal ${comma(approx.federal)}% · Estadual ${comma(approx.state)}% · Municipal ${comma(approx.municipal)}%`,
    );

  const desc = store.descriptions[s.legalEntityId] ?? defaultDescriptionConfig(s.legalEntityId);
  if (!desc.fields.includes("lot") || !desc.fields.includes("expiry"))
    add(
      "description",
      "Descrição automática",
      "warning",
      "O lote ou a validade estão desligados: a nota sai sem a rastreabilidade",
      "Ligue o lote e a validade na descrição",
    );
  else if (desc.fields.some((f) => C.FISCAL_DESCRIPTION_SENSITIVE_FIELDS.includes(f)))
    add(
      "description",
      "Descrição automática",
      "warning",
      "Dados pessoais do paciente ligados na descrição (LGPD)",
      "Confirme a necessidade ou desligue os dados do paciente",
    );
  else add("description", "Descrição automática", "ok", "Com lote e validade, sem dados do paciente");

  if (s.establishment?.issuerChannel === "municipal_system")
    add(
      "issuer_channel",
      "Canal de emissão",
      "error",
      "Sistema da prefeitura: sem integração, a emissão automática não sai",
      "Emita pelo sistema da prefeitura até a integração",
    );
  else add("issuer_channel", "Canal de emissão", "ok", "API da NFS-e Nacional");

  if (!s.municipalityCode)
    add("municipality", "Município", "error", "Sem o código IBGE do município", "Informe o município do CNPJ");
  else add("municipality", "Município", "ok", `IBGE ${s.municipalityCode}`);

  if (env === "production")
    add("environment", "Ambiente", "warning", "Produção: notas com valor fiscal", "Confirme com a contabilidade");
  else if (env === "homologation")
    add("environment", "Ambiente", "ok", "Produção Restrita (homologação, sem valor fiscal)");
  else
    add(
      "environment",
      "Ambiente",
      s.enabled ? "ok" : "disabled",
      s.enabled ? "Emissor padrão (simulado, sem valor fiscal)" : "Emissão desligada",
    );
  return out;
}
