import * as C from "@sl/contracts";
import { journeyOf } from "../../features/packages/journey-model";
import { authorize, day, fail, getCommerceStore, now, parse } from "../commerce/store";
import { createPackageReads } from "./reads";

/** Apenas no servidor sintético e nos testes. O contrato e as doses vêm da venda criada no próprio cenário. */
export async function mockJourney(session: C.SessionContext, body: unknown) {
  const input = parse(C.PackageJourneyRequestSchema, body);
  await authorize(session, "patients.read");
  await authorize(session, "sales.read");
  if (input.unitId !== session.activeUnitId) fail("resource.not_found");
  const api = createPackageReads(session);
  const rows: C.PackageJourneyRow[] = [];
  let detail: C.PackageJourneyPage["detail"] = null;
  const today = day(session, input.unitId);
  const text = (input.text ?? "").replace(/^#/, "").trim();
  const name = C.normalizePersonName(text);
  for (const sale of getCommerceStore(session).sales) {
    if (!sale.confirmed || sale.unitId !== input.unitId) continue;
    for (const item of sale.items) {
      if (!item.beneficiary || !item.package || (input.saleItemId && item.id !== input.saleItemId)) continue;
      const match = C.normalizePersonName(item.beneficiary.name + " " + (sale.payer?.name ?? ""));
      if (text && (!name || !match.includes(name)) && text !== String(sale.number)) continue;
      const personId = item.beneficiary.personId;
      const statement = (await api.statement(personId, input.unitId)).items.find((p) => p.saleItemId === item.id);
      if (!statement) continue;
      const states = journeyOf(statement.doses);
      const nextAt = states.next?.scheduled?.startsAt ?? null;
      const until = statement.usableUntil;
      rows.push({
        saleItemId: item.id,
        saleNumber: statement.saleNumber,
        person: item.beneficiary.name,
        packageName: item.itemName,
        payment: sale.paymentStatus,
        usableUntil: until,
        contracted: statement.contracted,
        applied: states.applied.length,
        scheduled: states.scheduled.length,
        unscheduled: states.unscheduled.length,
        cancelled: states.cancelled.length,
        expired: states.expired.length,
        review: states.review.length,
        incomplete: false,
        nextAt,
        today: states.scheduled.some((d) => d.scheduled && day(session, input.unitId, d.scheduled.startsAt) === today),
        due:
          states.available > 0 && !!until && until >= today && until <= C.addDays(today, C.PACKAGE_JOURNEY_NEAR_DAYS),
      });
      if (input.saleItemId)
        detail = {
          personId,
          statement,
          termVersion: item.package.termVersion,
          reserved: states.scheduled.filter((d) => d.scheduled && d.status === "reserved").map((d) => d.entitlementId),
        };
    }
  }
  if (input.saleItemId && !detail) fail("resource.not_found");
  const filtered = rows.filter((r) => {
    const filter = input.filter;
    if (!filter || filter === "all") return true;
    if (filter === "completed") return !!r.contracted && r.applied === r.contracted;
    return Boolean(r[filter]);
  });
  const offset = input.offset ?? 0;
  return C.PackageJourneyPageSchema.parse({
    rows: filtered.slice(offset, offset + C.PACKAGE_JOURNEY_PAGE_SIZE),
    detail,
    asOf: now(),
    today: rows.filter((r) => r.today).length,
    unscheduled: rows.filter((r) => r.unscheduled).length,
    due: rows.filter((r) => r.due).length,
    expired: rows.filter((r) => r.expired).length,
    total: filtered.length,
  });
}
