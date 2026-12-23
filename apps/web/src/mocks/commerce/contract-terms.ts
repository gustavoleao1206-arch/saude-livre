import * as C from "@sl/contracts";
import { fail, find, itemName, money, cents, now, parse, stamp, type CommerceStore } from "./store";

/** O que o aditivo muda no contrato, guardado até a decisão de outra pessoa. */
export interface StoredAmendment {
  contract: Partial<Pick<C.CompanyContract, "endsOn" | "units" | "paymentTermDays" | "installments" | "notes">> & {
    lateFinePercent?: string;
    lateInterestPercent?: string;
  };
  terms: Partial<C.ContractTerms>;
  table: C.ContractPriceTable | null;
}

/** Os campos de um contrato novo, em rascunho. */
export const contractDefaults = (u: { id: string; name: string }) => ({
  unitId: u.id,
  unitName: u.name,
  units: [{ id: u.id, name: u.name }],
  inForce: false,
  validity: "none" as const,
  externalNumber: null,
  payer: "company" as const,
  status: "draft" as const,
  salesCount: 0,
  version: 1,
  terms: C.DEFAULT_CONTRACT_TERMS,
  prices: [],
  priceTables: [],
  amendments: [],
  deadlines: [],
  withholding: null,
  activationNeedsOther: false,
  activated: null,
  ended: null,
  cancelled: null,
});

/** A tabela que vale hoje; no rascunho ou antes do início, a que vai valer primeiro. */
export function currentTable(r: C.CompanyContract, today: string): C.ContractPriceTable | null {
  const day = today < r.startsOn ? r.startsOn : today;
  return C.priceTableOn(r.priceTables, day) ?? (r.status === "draft" ? (r.priceTables[0] ?? null) : null);
}
export const inlinePrices = (table: C.ContractPriceTable | null, unitId: string): C.CompanyContractPrice[] =>
  (table?.items ?? []).flatMap(({ itemKind, itemId, itemName: name, price, unitId: own }) =>
    itemKind !== "package" && (own === null || own === unitId) ? [{ itemKind, itemId, itemName: name, price }] : [],
  );

export function priceItemRows(
  db: CommerceStore,
  s: C.SessionContext,
  items: readonly (C.ContractPriceItemInput | C.CompanyContractPriceInput)[],
  path: string,
): C.ContractPriceItem[] {
  return items.map((raw, i) => {
    const v = parse(C.ContractPriceItemInputSchema, raw);
    let name: string;
    try {
      name = itemName(db, s, v.itemKind, v.itemId);
    } catch {
      fail("validation_failed", `${path}.${i}.itemId`, "Selecione uma vacina, um serviço ou um pacote ativo.");
    }
    return {
      ...v,
      itemName: name,
      unitName: s.units.find((u) => u.id === v.unitId)?.name ?? null,
      price: money(cents(v.price)),
      listPrice: v.listPrice && money(cents(v.listPrice)),
      discountPercent: v.discountPercent && money(cents(v.discountPercent)),
    };
  });
}

export function storedTerms(s: C.SessionContext, current: C.ContractTerms, input?: C.ContractTermsInput) {
  if (!input) return current;
  const { responsibleUserId, ...rest } = parse(C.ContractTermsInputSchema, input);
  return parse(C.ContractTermsSchema, {
    ...current,
    ...rest,
    ...(rest.receivingUnitId !== undefined && {
      receivingUnitName: s.units.find((u) => u.id === rest.receivingUnitId)?.name ?? null,
    }),
    ...(responsibleUserId !== undefined && {
      responsible: responsibleUserId ? { userId: responsibleUserId, name: s.user.name } : null,
    }),
  });
}

function pending(r: C.CompanyContract, amendmentId: string) {
  const a = find(r.amendments, amendmentId);
  if (a.status !== "pending") fail("contract.invalid_transition");
  return a;
}
export function approveAmendment(db: CommerceStore, s: C.SessionContext, r: C.CompanyContract, amendmentId: string) {
  const a = pending(r, amendmentId);
  if (a.created.userId === s.user.id) fail("contract.self_approval");
  const stored = db.amendmentDrafts[amendmentId]!;
  Object.assign(r, stored.contract, { version: r.version + 1, updatedAt: now() });
  r.terms = { ...r.terms, ...stored.terms };
  if (stored.table) r.priceTables.unshift({ ...stored.table, status: "approved", approved: stamp(s) });
  Object.assign(a, { status: "approved", approved: stamp(s) });
}
export function rejectAmendment(
  db: CommerceStore,
  s: C.SessionContext,
  r: C.CompanyContract,
  amendmentId: string,
  reason: string,
) {
  const a = pending(r, amendmentId);
  delete db.amendmentDrafts[amendmentId];
  Object.assign(a, { status: "rejected", rejected: { ...stamp(s), reason } });
  Object.assign(r, { version: r.version + 1, updatedAt: now() });
}
