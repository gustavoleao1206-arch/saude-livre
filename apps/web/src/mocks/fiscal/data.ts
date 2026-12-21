import * as C from "@sl/contracts";
import { adminStore } from "@/mocks/admin/store";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { FiscalData } from "@/features/fiscal/data";
import {
  clone,
  fail,
  find,
  getCommerceStore,
  id,
  now,
  page,
  parse,
  stamp,
  unit,
  version,
} from "@/mocks/commerce/store";
import {
  createFiscalDescriptionMock,
  freezeFiscalContent,
  type FiscalDescriptionStore,
} from "@/mocks/fiscal/description";
import {
  createFiscalDistributionMock,
  emptyDistribution,
  type FiscalDistributionStore,
} from "@/mocks/fiscal/distribution";
import { createFiscalAdvanceTaxesMock } from "@/mocks/fiscal/advance-taxes";
import { createFiscalAssessmentsMock, resetAssessmentStore } from "@/mocks/fiscal/assessments";
import { createFiscalWithholdingsMock } from "@/mocks/fiscal/withholdings";
import { currentApplication } from "@/mocks/commerce/advances";
import { doseToNote, freezePackageTimings, noteView, saleNoteAmount, saleNotesOf } from "@/mocks/fiscal/sale-notes";
import { createFiscalCreditsMock, resetCreditStore } from "@/mocks/fiscal/credits";
import { createFiscalIbptMock, type FiscalIbptStore } from "@/mocks/fiscal/ibpt";
import { createFiscalNationalTestMock, type FiscalNationalTestStore } from "@/mocks/fiscal/national-test";
import { createNfeDocumentsMock } from "@/mocks/fiscal/nfe";
import { resetNfeStore } from "@/mocks/fiscal/nfe-store";
interface FiscalStore extends FiscalDescriptionStore, FiscalIbptStore, FiscalNationalTestStore {
  distribution: FiscalDistributionStore["distribution"];
  sequences: Record<string, number>;
  certificates: Record<string, C.FiscalCertificate>;
  cancelRejections: Record<string, string>;
  cancelReasons: Record<string, C.FiscalCancelReasonCode>;
  /** Controle de teste por CNPJ; remova a entrada para permitir nova tentativa. */
  accountingExportRejections: Record<
    string,
    | { code: "fiscal.export_limit_reached"; retryAfterSeconds?: number }
    | { code: "fiscal.export_too_large"; detail?: string }
  >;
  /** Controle de teste por nota e formato; remova a entrada para permitir nova tentativa. */
  downloadRejections: Record<
    string,
    Partial<
      Record<"xml" | "danfse", { code: "fiscal.provider_unavailable" | "fiscal.document_without_xml"; detail: string }>
    >
  >;
}
const stores = new Map<string, FiscalStore>();
export function resetFiscalStore() {
  stores.clear();
  resetNfeStore();
  resetCreditStore();
  resetAssessmentStore();
}
export function getFiscalStore(session: C.SessionContext): FiscalStore {
  let store = stores.get(session.tenant.id);
  if (!store) {
    store = {
      settings: [],
      documents: [],
      sequences: {},
      certificates: {},
      cancelRejections: {},
      cancelReasons: {},
      accountingExportRejections: {},
      downloadRejections: {},
      descriptions: {},
      taxRates: [],
      taxClassifications: [],
      contents: {},
      dps: {},
      dpsSequences: [],
      distribution: emptyDistribution(),
      ibpt: {},
      ibptAnswers: {},
      nationalTests: {},
      nationalTestAnswers: {},
      packageTimings: {},
      noteApplications: {},
    };
    stores.set(session.tenant.id, store);
  }
  const entities = [
    ...adminStore.entities,
    ...session.units.map((u) => ({ id: u.legalEntityId, cnpj: u.legalEntityCnpj, corporateName: u.legalEntityName })),
  ];
  for (const entity of entities) {
    if (store.settings.some((s) => s.legalEntityId === entity.id)) continue;
    store.settings.push(
      C.FiscalSettingsSchema.parse({
        legalEntityId: entity.id,
        cnpj: entity.cnpj,
        corporateName: entity.corporateName,
        configured: false,
        enabled: false,
        enabledAt: null,
        municipalRegistration: null,
        municipalityCode: null,
        taxRegime: "lucro_real",
        serviceCode: null,
        serviceDescription: null,
        issRate: "0.00",
        cbsRate: "0.90",
        ibsRate: "0.10",
        certificateConfigured: false,
        certificateExpiresAt: null,
        national: C.FiscalNationalSettingsUpdateSchema.parse({}),
        version: 0,
        updated: null,
      }),
    );
  }
  return store;
}
function syncDpsSequence(store: FiscalStore, legalEntityId: string, national: C.FiscalNationalSettings) {
  const { environment, dpsNextNumber } = national;
  if (!national.dpsSeries) return;
  const series = C.canonicalDpsSeries(national.dpsSeries);
  national.dpsSeries = series;
  if (environment === "disabled") return;
  let sequence = store.dpsSequences.find(
    (s) => s.legalEntityId === legalEntityId && s.environment === environment && s.series === series,
  );
  if (!sequence) {
    sequence = { legalEntityId, environment, series, nextNumber: dpsNextNumber };
    store.dpsSequences.push(sequence);
  }
  sequence.nextNumber = Math.max(sequence.nextNumber, dpsNextNumber);
  for (const doc of store.documents) {
    const dps = store.dps[doc.id];
    if (
      doc.legalEntity.id === legalEntityId &&
      dps?.environment === null &&
      C.canonicalDpsSeries(dps.series) === series
    )
      sequence.nextNumber = Math.max(sequence.nextNumber, dps.number + 1);
  }
  national.dpsNextNumber = sequence.nextNumber;
  return sequence;
}
function taxSnapshot(amount: string, settings: C.FiscalSettings) {
  const tax = (rate: string) =>
    C.centsToMoney((C.moneyToCents(amount) * BigInt(Math.round(Number(rate) * 100)) + 5000n) / 10000n);
  return {
    serviceCode: settings.serviceCode!,
    issRate: settings.issRate,
    issAmount: tax(settings.issRate),
    cbsRate: settings.cbsRate,
    cbsAmount: tax(settings.cbsRate),
    ibsRate: settings.ibsRate,
    ibsAmount: tax(settings.ibsRate),
  };
}
export function createFiscalMock(session: C.SessionContext): FiscalData {
  const db = () => getFiscalStore(session);
  function allow(permission: C.PermissionCode, network = false) {
    if (!(network ? session.networkPermissions : session.permissions).includes(permission)) fail("access.forbidden");
  }
  function document(id: string, permission: C.PermissionCode) {
    allow(permission);
    const row = find(db().documents, id);
    unit(session, row.unit.id, permission, false);
    return row;
  }
  function settingsFor(legalEntityId: string) {
    const settings = db().settings.find((s) => s.legalEntityId === legalEntityId);
    if (!settings?.enabled || !settings.serviceCode) fail("fiscal.not_configured");
    return settings;
  }
  function downloadable(id: string, format: "xml" | "danfse") {
    const d = document(id, "fiscal.read");
    if (
      (d.environment !== "homologation" && d.environment !== "production") ||
      (d.status !== "authorized" && d.status !== "cancelled")
    )
      fail("fiscal.document_without_xml");
    const rejection = db().downloadRejections[id]?.[format];
    if (rejection) fail(rejection.code, undefined, rejection.detail);
    return d;
  }
  function exportEntities(): C.FiscalExportLegalEntity[] {
    return db().settings.map((settings) => {
      const entity = adminStore.entities.find((item) => item.id === settings.legalEntityId);
      const timezones = session.units
        .filter((item) => item.legalEntityId === settings.legalEntityId)
        .map((item) => item.timezone);
      const latestMonth = (timezones.length ? timezones : ["America/Maceio"])
        .map((timeZone) => {
          const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(
            new Date(),
          );
          return `${parts.find((part) => part.type === "year")!.value}-${parts.find((part) => part.type === "month")!.value}`;
        })
        .sort()
        .at(-1)!;
      return {
        id: settings.legalEntityId,
        cnpj: settings.cnpj,
        corporateName: settings.corporateName,
        tradeName: entity?.tradeName ?? null,
        status: entity?.status ?? "active",
        latestMonth,
        suggestedMonth: C.previousFiscalMonth(latestMonth),
      };
    });
  }
  return {
    ...createFiscalDescriptionMock(session, db),
    ...createFiscalDistributionMock(session, db),
    ...createFiscalIbptMock(session, db),
    ...createFiscalNationalTestMock(session, db),
    ...createNfeDocumentsMock(session),
    ...createFiscalCreditsMock(session, db),
    ...createFiscalAdvanceTaxesMock(session, db),
    ...createFiscalAssessmentsMock(session),
    ...createFiscalWithholdingsMock(session),
    settings: async () => {
      allow("fiscal.settings.manage", true);
      return parse(C.FiscalSettingsListSchema, clone({ items: db().settings }));
    },
    updateSettings: async (legalEntityId, input) => {
      allow("fiscal.settings.manage", true);
      const value = parse(C.FiscalSettingsUpdateRequestSchema, input);
      const row = db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
      version(row, value);
      if (value.national) {
        if (value.national.environment === "production") fail("fiscal.national_production_locked");
        if (value.national.environment !== "disabled") {
          const certificate = db().certificates[legalEntityId];
          if (!certificate || new Date(certificate.notAfter).getTime() <= Date.now())
            fail("fiscal.national_certificate_required");
        }
        syncDpsSequence(db(), legalEntityId, value.national);
        if (value.national.approximateTaxes) {
          for (const tax of ["federal", "state", "municipal"] as const)
            value.national.approximateTaxes[tax] = Number(value.national.approximateTaxes[tax]).toFixed(2);
        }
      }
      freezePackageTimings(session, db(), legalEntityId);
      const enabledAt = value.enabled ? (row.enabledAt ?? now()) : null;
      Object.assign(row, value, {
        national: value.national ?? row.national,
        version: row.version + 1,
        configured: true,
        enabledAt,
        issRate: Number(value.issRate).toFixed(2),
        cbsRate: Number(value.cbsRate).toFixed(2),
        ibsRate: Number(value.ibsRate).toFixed(2),
        updated: stamp(session),
      });
      return parse(C.FiscalSettingsSchema, clone(row));
    },
    documents: async (query) => {
      allow("fiscal.read");
      const q = parse(C.FiscalDocumentListQuerySchema, query);
      unit(session, q.unitId, "fiscal.read");
      const rows = db()
        .documents.filter(
          (d) =>
            d.unit.id === q.unitId && (!q.status || d.status === q.status) && (!q.saleId || d.sale.id === q.saleId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const found = page(rows, q);
      return parse(C.FiscalDocumentPageSchema, { ...found, items: found.items.map((d) => noteView(session, db(), d)) });
    },
    saleNotes: async (saleId) => {
      allow("fiscal.read");
      const sale = find(getCommerceStore(session).sales, saleId);
      unit(session, sale.unitId, "fiscal.read", false);
      return parse(C.FiscalSaleNotesSchema, clone(saleNotesOf(session, db(), sale)));
    },
    document: async (id) => parse(C.FiscalDocumentSchema, noteView(session, db(), clone(document(id, "fiscal.read")))),
    enqueue: async (input) => {
      allow("fiscal.write");
      const { saleId, entitlementId } = parse(C.FiscalDocumentCreateRequestSchema, input);
      const sale = find(getCommerceStore(session).sales, saleId);
      unit(session, sale.unitId, "fiscal.write", false);
      if (!C.saleAcceptsFiscalDocument(sale)) fail("fiscal.sale_not_paid");
      const settings = settingsFor(sale.legalEntityId);
      const dose = entitlementId ? doseToNote(session, db(), sale, entitlementId) : null;
      const amount = dose?.amount ?? saleNoteAmount(db(), sale);
      if (C.moneyToCents(amount) <= 0n)
        fail("validation_failed", "saleId", "Esta venda só tem pacote, e a nota dele sai em cada dose aplicada");
      if (
        db().documents.some(
          (d) =>
            d.sale.id === saleId &&
            d.status !== "cancelled" &&
            (d.dose?.entitlementId ?? null) === (entitlementId ?? null),
        )
      )
        fail("fiscal.document_exists");
      const d = parse(C.FiscalDocumentSchema, {
        id: id(),
        kind: "nfse",
        status: "queued",
        environment: null,
        sale: { id: sale.id, number: sale.number },
        unit: { id: sale.unitId, name: sale.unitName },
        legalEntity: { id: settings.legalEntityId, cnpj: settings.cnpj, corporateName: settings.corporateName },
        taker: {
          kind: sale.customerKind,
          name: sale.company?.corporateName ?? sale.payer?.name ?? "Consumidor fictício",
        },
        amount,
        ...taxSnapshot(amount, settings),
        dose: dose && { entitlementId: dose.entitlementId, vaccine: dose.vaccine, appliedOn: dose.appliedOn },
        number: null,
        accessKey: null,
        issuedAt: null,
        attempts: 0,
        rejection: null,
        cancelled: null,
        createdAt: now(),
      });
      db().documents.push(d);
      return clone(d);
    },
    retry: async (id) => {
      const d = document(id, "fiscal.write");
      if (d.status !== "rejected") fail("fiscal.invalid_status");
      const sale = find(getCommerceStore(session).sales, d.sale.id);
      const amount = d.dose ? doseToNote(session, db(), sale, d.dose.entitlementId).amount : saleNoteAmount(db(), sale);
      Object.assign(d, taxSnapshot(amount, settingsFor(d.legalEntity.id)), { amount, status: "queued" });
      return parse(C.FiscalDocumentSchema, clone(d));
    },
    cancel: async (id, input) => {
      const d = document(id, "fiscal.write");
      const value = parse(C.FiscalDocumentCancelRequestSchema, input);
      if (d.status !== "authorized") fail("fiscal.invalid_status");
      if (db().cancelRejections[id]) fail("fiscal.cancel_rejected", undefined, db().cancelRejections[id]);
      db().cancelReasons[id] = value.reasonCode;
      Object.assign(d, { status: "cancelled", cancelled: { ...stamp(session), reason: value.reason } });
      return parse(C.FiscalDocumentSchema, clone(d));
    },
    certificate: async (legalEntityId) => {
      allow("fiscal.settings.manage", true);
      if (!db().settings.some((s) => s.legalEntityId === legalEntityId)) fail("resource.not_found");
      const certificate = db().certificates[legalEntityId];
      return parse(C.FiscalCertificateStateSchema, {
        certificate: certificate
          ? clone({
              ...certificate,
              expiresInDays: Math.floor((new Date(certificate.notAfter).getTime() - Date.now()) / 86_400_000),
            })
          : null,
      });
    },
    uploadCertificate: async (legalEntityId, input) => {
      allow("fiscal.settings.manage", true);
      const row = db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
      if (!input.pfxBase64) fail("fiscal.certificate_invalid", "pfxBase64");
      const value = parse(C.FiscalCertificateUploadRequestSchema, input);
      if (value.password !== "senha-de-teste") fail("fiscal.certificate_invalid");
      // Bytes fictícios não são abertos nem armazenados. Só metadados permanecem no mock.
      const certificate = parse(C.FiscalCertificateSchema, {
        id: id(),
        legalEntityId,
        status: "active",
        cnpj: row.cnpj,
        subjectName: "Titular fictício do certificado A1",
        issuerName: "Emissora fictícia de testes",
        serialNumber: "SERIE-FICTICIA",
        fingerprint: "0".repeat(64),
        notBefore: now(),
        notAfter: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        expiresInDays: 365,
        uploaded: stamp(session),
        ended: null,
      });
      db().certificates[legalEntityId] = certificate;
      row.certificateConfigured = true;
      row.certificateExpiresAt = certificate.notAfter;
      return parse(C.FiscalCertificateStateSchema, clone({ certificate }));
    },
    downloadXml: async (id) => {
      const d = downloadable(id, "xml");
      return {
        fileName: `NFSe-${d.number}.xml`,
        blob: new Blob(['<?xml version="1.0" encoding="UTF-8"?><NFSe>Documento fictício, sem valor fiscal.</NFSe>'], {
          type: "application/xml",
        }),
      };
    },
    downloadDanfse: async (id) => {
      const d = downloadable(id, "danfse");
      return {
        fileName: `DANFSe-${d.number}.pdf`,
        blob: new Blob(["%PDF-1.4\n% DANFSe fictício para testes, sem valor fiscal.\n%%EOF"], {
          type: "application/pdf",
        }),
      };
    },
    accountingExportOptions: async () => {
      allow("fiscal.export", true);
      return parse(C.FiscalExportOptionsSchema, {
        legalEntities: exportEntities(),
        earliestMonth: C.FISCAL_EXPORT_EARLIEST_MONTH,
        exportsPerHour: 10,
      });
    },
    downloadAccountingExport: async (query) => {
      allow("fiscal.export", true);
      const { legalEntityId, month } = parse(C.FiscalAccountingExportQuerySchema, query);
      const entity = exportEntities().find((item) => item.id === legalEntityId) ?? fail("resource.not_found");
      if (month > entity.latestMonth) fail("validation_failed", "month", "Este mês ainda não começou.");
      const rejection = db().accountingExportRejections[legalEntityId];
      if (rejection) {
        const { code, ...extra } = rejection;
        throw new ProblemError(problemFromCode(code, extra));
      }
      return {
        fileName: C.fiscalExportFileName(entity.cnpj, month),
        blob: new Blob(["Pacote contábil fictício para testes, sem valor fiscal."], { type: "application/zip" }),
      };
    },
    removeCertificate: async (legalEntityId) => {
      allow("fiscal.settings.manage", true);
      const row = db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
      if (!db().certificates[legalEntityId]) fail("resource.not_found");
      delete db().certificates[legalEntityId];
      row.certificateConfigured = false;
      row.certificateExpiresAt = null;
      return { certificate: null };
    },
  };
}
/** Controle exclusivo de teste: simula o trabalho assíncrono do emissor, sem temporizadores ou rede. */
export function processFiscalQueue(session: C.SessionContext) {
  const db = getFiscalStore(session);
  for (const d of db.documents.filter((d) => d.status === "queued")) {
    const national = db.settings.find((s) => s.legalEntityId === d.legalEntity.id)?.national;
    const reserved = db.dps[d.id];
    if (reserved && (!national || national.environment === "disabled")) continue;
    const application = d.dose && currentApplication(d.dose.entitlementId);
    if (d.dose && !application) {
      d.status = "rejected";
      d.rejection = {
        code: "DOSE-ESTORNADA",
        message: "A dose desta nota foi estornada antes da emissão. Se for aplicada de novo, a nota volta para a fila.",
      };
      continue;
    }
    if (application) db.noteApplications[d.id] = application.id;
    d.attempts += 1;
    // ADR-0049: o retrato da nota e a DPS (série e número) são gravados uma vez, quando ela sai da fila.
    freezeFiscalContent(session, db, d);
    const sequence = national && !reserved ? syncDpsSequence(db, d.legalEntity.id, national) : null;
    if (national && sequence) {
      db.dps[d.id] = {
        environment: sequence.environment,
        series: sequence.series,
        number: sequence.nextNumber,
        transmittedAt: now(),
      };
      sequence.nextNumber += 1;
      national.dpsNextNumber = sequence.nextNumber;
    }
    if (reserved?.environment === null) {
      d.status = "rejected";
      d.rejection = {
        code: "dps_environment_unknown",
        message: "A DPS foi reservada sem registro do ambiente. Solicite a conferência da reserva antes de reenviar.",
      };
    } else if (reserved && reserved.environment !== national?.environment) {
      d.status = "rejected";
      d.rejection = {
        code: "dps_environment_mismatch",
        message:
          "O ambiente atual difere do ambiente da reserva da DPS. Confira a configuração do CNPJ antes de reenviar.",
      };
    } else if (d.serviceCode === "999999") {
      d.status = "rejected";
      d.rejection = { code: "E0312", message: "Código de tributação nacional inválido para o município (simulação)." };
    } else {
      d.status = "authorized";
      const environment = national?.environment;
      d.environment = environment && environment !== "disabled" ? environment : "simulated";
      d.number = String((db.sequences[d.legalEntity.id] = (db.sequences[d.legalEntity.id] ?? 0) + 1));
      d.accessKey = `SIM${d.id.replaceAll("-", "").toUpperCase()}`;
      d.issuedAt = now();
      d.rejection = null;
    }
    C.FiscalDocumentSchema.parse(d);
  }
  return clone(db.documents);
}
