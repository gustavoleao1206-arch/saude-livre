import * as C from "@sl/contracts";
import { currentApplication, doseCents } from "@/mocks/commerce/advances";
import { day, fail, getCommerceStore, type StoredSale } from "@/mocks/commerce/store";

/** A nota do pacote em cada dose (ADR-0055 §4) na API fictícia. */
export interface FiscalSaleNotesStore {
  settings: C.FiscalSettings[];
  documents: C.FiscalDocument[];
  /** O momento da nota gravado na quitação: a mudança no CNPJ só vale para as vendas quitadas depois. */
  packageTimings: Record<string, C.FiscalPackageNoteTiming>;
  /** A aplicação que cada nota autorizada descreve. */
  noteApplications: Record<string, string>;
}

const settingTiming = (store: FiscalSaleNotesStore, legalEntityId: string) =>
  store.settings.find((s) => s.legalEntityId === legalEntityId)?.establishment?.packageNoteTiming ?? "payment";
/** Nulo: a venda ainda não foi quitada. */
export function packageTiming(store: FiscalSaleNotesStore, sale: StoredSale): C.FiscalPackageNoteTiming | null {
  const frozen = store.packageTimings[sale.id];
  if (frozen) return frozen;
  return C.saleAcceptsFiscalDocument(sale) ? settingTiming(store, sale.legalEntityId) : null;
}
/** Antes de mudar o CNPJ: as vendas já quitadas ficam como estão. */
export function freezePackageTimings(s: C.SessionContext, store: FiscalSaleNotesStore, legalEntityId: string) {
  for (const sale of getCommerceStore(s).sales)
    if (sale.legalEntityId === legalEntityId && C.saleAcceptsFiscalDocument(sale))
      store.packageTimings[sale.id] ??= settingTiming(store, legalEntityId);
}

const packageDoses = (s: C.SessionContext, saleId: string) =>
  getCommerceStore(s).entitlements.filter((d) => d.saleId === saleId && d.package);
const appliedOn = (s: C.SessionContext, sale: StoredSale, entitlementId: string) => {
  const application = currentApplication(entitlementId);
  return application && day(s, sale.unitId, application.applied.at);
};
/** A nota da venda: tudo ou, com a nota por dose, só o que não é pacote. */
export function saleNoteAmount(store: FiscalSaleNotesStore, sale: StoredSale): string {
  if (packageTiming(store, sale) !== "application") return sale.total;
  return C.centsToMoney(
    sale.items.filter((i) => i.itemKind !== "package").reduce((total, i) => total + C.moneyToCents(i.total), 0n),
  );
}
/** A dose que pode ter nota agora, ou o motivo da recusa. */
export function doseToNote(s: C.SessionContext, store: FiscalSaleNotesStore, sale: StoredSale, entitlementId: string) {
  const dose = packageDoses(s, sale.id).find((d) => d.id === entitlementId);
  if (!dose) fail("validation_failed", "entitlementId", "A dose não é de um pacote desta venda");
  if (packageTiming(store, sale) !== "application")
    fail("validation_failed", "entitlementId", "Nesta venda, o pacote sai na nota do pagamento");
  const on = appliedOn(s, sale, entitlementId);
  if (!on) fail("validation_failed", "entitlementId", "A nota da dose sai depois que ela é aplicada");
  return { entitlementId, amount: C.centsToMoney(doseCents(sale, dose)), vaccine: dose.vaccineName, appliedOn: on };
}

/** A nota com a dose e o que conferir, calculados na leitura. */
export function noteView(s: C.SessionContext, store: FiscalSaleNotesStore, d: C.FiscalDocument): C.FiscalDocument {
  const sale = getCommerceStore(s).sales.find((v) => v.id === d.sale.id);
  if (!sale) return d;
  const entitlement = d.dose && packageDoses(s, sale.id).find((e) => e.id === d.dose!.entitlementId);
  const dose = d.dose ? { ...d.dose, appliedOn: appliedOn(s, sale, d.dose.entitlementId) } : null;
  let review: C.FiscalNoteReview | null = null;
  if (d.status === "authorized") {
    const noted = store.noteApplications[d.id];
    const amount = entitlement ? C.centsToMoney(doseCents(sale, entitlement)) : saleNoteAmount(store, sale);
    if (dose && !dose.appliedOn) review = "dose_reversed";
    else if (dose && noted && noted !== currentApplication(dose.entitlementId)?.id) review = "application_changed";
    else if (amount !== d.amount) review = "amount_changed";
  }
  return { ...d, dose, review };
}

export function saleNotesOf(s: C.SessionContext, store: FiscalSaleNotesStore, sale: StoredSale): C.FiscalSaleNotes {
  const timing = packageTiming(store, sale);
  const settled = C.saleAcceptsFiscalDocument(sale);
  const documents = store.documents
    .filter((d) => d.sale.id === sale.id && d.status !== "cancelled")
    .map((d) => noteView(s, store, d));
  const ref = (d: C.FiscalDocument | undefined) => ({
    document: d ? { id: d.id, status: d.status, number: d.number } : null,
    review: d?.review ?? null,
  });
  const whole = documents.find((d) => !d.dose);
  const amount = saleNoteAmount(store, sale);
  const positive = C.moneyToCents(amount) > 0n;
  const doses = timing === "application" ? packageDoses(s, sale.id) : [];
  const rows = doses.map((dose) => {
    const note = documents.find((d) => d.dose?.entitlementId === dose.id);
    const on = appliedOn(s, sale, dose.id);
    return {
      entitlementId: dose.id,
      vaccine: dose.vaccineName,
      appliedOn: on,
      amount: C.centsToMoney(doseCents(sale, dose)),
      ...ref(note),
      missing: settled && on !== null && !note,
    };
  });
  return {
    sale: { id: sale.id, number: sale.number },
    timing,
    note: positive || whole ? { amount, ...ref(whole), missing: settled && positive && !whole } : null,
    doses: rows.filter((r) => r.appliedOn || r.document),
    waitingDoses: doses.filter((d) => d.status !== "cancelled" && !appliedOn(s, sale, d.id)).length,
  };
}
