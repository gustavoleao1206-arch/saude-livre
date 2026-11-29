import * as C from "@sl/contracts";
import { getPatientStore } from "@/mocks/patients/store";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { applicationsStore } from "@/mocks/applications/store";
import { cents, currentPrice, fail, find, id, money, now, type CommerceStore, type StoredSale } from "./store";
export function packageDraft(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  input: C.SaleItemRequest,
  index: number,
): NonNullable<C.SaleItem["package"]> {
  const p = find(db.packages, input.itemId);
  if (p.status !== "active") fail("package.inactive", `items.${index}.itemId`);
  const term = db.packageTerms.find((t) => t.current && t.status === "published");
  if (!term) fail("package.term_missing", `items.${index}.itemId`);
  packagePrices(db, s, unitId, p.current, `items.${index}.itemId`);
  const person = getPatientStore(s.tenant.id).people.find((p) => p.id === input.beneficiaryPersonId);
  const warnings: C.PackageSaleWarning[] = [];
  if (person?.birthDate) {
    const today = new Date(now()),
      birth = new Date(`${person.birthDate}T12:00:00Z`);
    const months =
      (today.getUTCFullYear() - birth.getUTCFullYear()) * 12 +
      today.getUTCMonth() -
      birth.getUTCMonth() -
      (today.getUTCDate() < birth.getUTCDate() ? 1 : 0);
    if ((p.ageFromMonths !== null && months < p.ageFromMonths) || (p.ageToMonths !== null && months > p.ageToMonths))
      warnings.push("age_out_of_range");
  }
  const groups = p.current.items.map((i) => i.cardGroup);
  const history =
    applicationsStore.applications.some(
      (a) => a.patient.personId === input.beneficiaryPersonId && !a.reversed && groups.includes(a.vaccine.cardGroup),
    ) ||
    applicationsStore.externalDoses.some(
      (a) => a.patientId === input.beneficiaryPersonId && !a.voided && groups.includes(a.cardGroup),
    );
  const applied = db.entitlements.some(
    (e) =>
      e.beneficiary?.personId === input.beneficiaryPersonId &&
      e.status === "applied" &&
      groups.includes(getSuppliesStore(s).vaccines.find((v) => v.id === e.vaccineId)?.cardGroup ?? null),
  );
  if (history || applied) warnings.push("vaccine_already_taken");
  return { versionId: p.current.id, versionNumber: p.current.number, termVersion: term.version, warnings };
}
export function packagePrices(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  v: C.VaccinePackageVersion,
  path = "items",
) {
  return v.items.flatMap((i) => {
    let price: string;
    try {
      price = currentPrice(db, s, unitId, "vaccine", i.vaccineId).price;
      if (cents(price) <= 0n) throw new Error();
    } catch {
      fail("package.vaccine_without_price", path);
    }
    return Array.from({ length: i.doses }, () => price);
  });
}
export function checkPackageDraft(db: CommerceStore, s: C.SessionContext, sale: StoredSale, item: C.SaleItem) {
  if (!item.package) return;
  const p = find(db.packages, item.itemId);
  if (p.status !== "active") fail("package.inactive");
  if (
    p.current.id !== item.package.versionId ||
    db.packageTerms.find((t) => t.current)?.version !== item.package.termVersion
  )
    fail("sale.price_changed");
  if (JSON.stringify(packagePrices(db, s, sale.unitId, p.current)) !== JSON.stringify(db.packageSnapshots[item.id]))
    fail("sale.price_changed");
}
export function addPackageDoses(db: CommerceStore, sale: StoredSale, item: C.SaleItem) {
  const p = find(db.packages, item.itemId),
    v = p.versions.find((v) => v.id === item.package!.versionId)!;
  const prices = db.packageSnapshots[item.id] ?? fail("package.vaccine_without_price");
  const allocations = C.packageAllocationCents(cents(item.total), prices.map(cents));
  const rows = v.items.flatMap((i) =>
    Array.from({ length: i.doses }, (_, n) => ({ ...i, doseIndex: n + 1, appliedAt: null })),
  );
  const dates = C.packageDueDates(sale.confirmed?.at ?? now(), rows);
  rows.forEach((r, n) =>
    db.entitlements.push({
      id: id(),
      saleId: sale.id,
      saleNumber: sale.number!,
      saleItemId: item.id,
      soldUnitId: sale.unitId,
      vaccineId: r.vaccineId,
      vaccineName: r.vaccineName,
      beneficiary: item.beneficiary,
      doseIndex: r.doseIndex,
      intent: "scheduled",
      status: "pending",
      applicationUnitId: null,
      createdAt: now(),
      cancelledAt: null,
      package: {
        packageId: p.id,
        packageName: p.name,
        position: r.position,
        vaccineDoses: r.doses,
        listPrice: prices[n]!,
        allocatedAmount: money(allocations[n]!),
        dueAt: dates[n]!,
        // (0.19.0) Sem prazo de uso no mock; as condições do modelo chegam com a T-0036.
        usableUntil: null,
        expired: false,
      },
    }),
  );
  item.package!.warnings = [];
}
export function refreshPackageDates(db: CommerceStore) {
  for (const sale of db.sales)
    for (const item of sale.items.filter((i) => i.package)) {
      const v = db.packages.find((p) => p.id === item.itemId)?.versions.find((v) => v.id === item.package!.versionId);
      const doses = db.entitlements.filter((d) => d.saleItemId === item.id && d.package);
      if (!v || !doses.length) continue;
      const dates = C.packageDueDates(
        sale.confirmed?.at ?? sale.created.at,
        doses.map((d) => ({
          position: d.package!.position,
          doseIndex: d.doseIndex,
          intervalDays: v.items.find((i) => i.position === d.package!.position)?.intervalDays ?? null,
          appliedAt:
            applicationsStore.applications.find((a) => a.entitlementId === d.id && !a.reversed)?.applied.at ?? null,
        })),
      );
      doses.forEach((d, n) => {
        d.package!.dueAt = dates[n]!;
      });
    }
}
