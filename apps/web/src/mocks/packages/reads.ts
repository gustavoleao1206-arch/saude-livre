import * as C from "@sl/contracts";
import type { PackagesData } from "@/features/packages/data";
import { intercompanySettings } from "@/mocks/intercompany/fixtures";
import { applicationsStore } from "@/mocks/applications/store";
import { createAppointmentsMock, type AppointmentsStore } from "@/mocks/appointments/data";
import { balances, getStockState } from "@/mocks/supplies/stock-state";
import { getCommerceStore, clone, day, fail, parse, currentPrice } from "@/mocks/commerce/store";
/** Explicit shared fixture for component tests that use an isolated agenda store. Never writes commerce. */
export const packageReadControls = { appointments: undefined as AppointmentsStore | undefined, reads: [] as string[] };
const open = (d: C.DoseEntitlement) => ["pending", "scheduled", "reserved"].includes(d.status);
const max0 = (n: bigint) => (n < 0n ? 0n : n);
const cents = C.moneyToCents,
  money = C.centsToMoney;
export function packageVersion(s: C.SessionContext, dose: C.DoseEntitlement) {
  const db = getCommerceStore(s);
  const sale = db.sales.find((v) => v.id === dose.saleId);
  const item = sale?.items.find((v) => v.id === dose.saleItemId);
  return db.packages
    .find((p) => p.id === dose.package?.packageId)
    ?.versions.find((v) => v.id === item?.package?.versionId);
}
export function packageDeadline(s: C.SessionContext, dose: C.DoseEntitlement) {
  const sale = getCommerceStore(s).sales.find((v) => v.id === dose.saleId);
  const version = packageVersion(s, dose);
  return sale?.confirmed && version
    ? C.packageUsableUntil(day(s, sale.unitId, sale.confirmed.at), version.usageMonths)
    : null;
}
export function packageAllowed(s: C.SessionContext, dose: C.DoseEntitlement, unitId: string) {
  if (dose.soldUnitId === unitId) return true;
  const sold = s.units.find((u) => u.id === dose.soldUnitId),
    target = s.units.find((u) => u.id === unitId);
  return (
    !!sold &&
    !!target &&
    (sold.legalEntityId === target.legalEntityId || intercompanySettings.crossEntityEnabled) &&
    !!packageVersion(s, dose)?.units.some((u) => u.id === unitId)
  );
}
function has(s: C.SessionContext, codes: C.PermissionCode[], unitId: string) {
  return (
    s.units.some((u) => u.id === unitId) &&
    codes.some((p) => s.networkPermissions.includes(p) || (unitId === s.activeUnitId && s.permissions.includes(p)))
  );
}
function check(s: C.SessionContext, codes: C.PermissionCode[], unitId: string) {
  if (!has(s, codes, unitId)) fail("access.forbidden");
}
function period(q: { from: string; to: string }) {
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86400000 + 1;
  if (days < 1 || days > C.PACKAGE_REPORT_MAX_DAYS)
    fail("validation_failed", "to", `Informe um período de 1 a ${C.PACKAGE_REPORT_MAX_DAYS} dias.`);
}
async function appointments(s: C.SessionContext, from: string, to: string, unitIds: string[]) {
  if (packageReadControls.appointments)
    return clone(
      packageReadControls.appointments.appointments.filter(
        (a) => unitIds.includes(a.unitId) && a.date >= from && a.date <= to,
      ),
    );
  // This simulates the server's internal read-only join, after the public operation's permission check.
  // The agenda store has no public getter; its existing list method is the only read adapter.
  const rows: C.Appointment[] = [];
  for (const unitId of unitIds) {
    const reader = createAppointmentsMock({
      ...s,
      activeUnitId: unitId,
      permissions: [...s.permissions, "appointments.read"],
    });
    for (let start = from; start <= to; start = C.addDays(start, C.APPOINTMENT_LIST_MAX_DAYS)) {
      const end = C.addDays(start, C.APPOINTMENT_LIST_MAX_DAYS - 1);
      rows.push(...(await reader.list({ unitId, from: start, to: end < to ? end : to })).items);
    }
  }
  return rows;
}
function statementRows(
  s: C.SessionContext,
  personId: string,
  unitId: string,
  agenda: C.Appointment[],
): (C.PatientPackage & { total: string; paid: string; toReceive: string })[] {
  const db = getCommerceStore(s);
  const all = db.entitlements.filter(
    (d) => d.package && d.beneficiary?.personId === personId && packageAllowed(s, d, unitId),
  );
  const groups = new Map<string, C.DoseEntitlement[]>();
  all.forEach((d) => groups.set(d.saleItemId, [...(groups.get(d.saleItemId) ?? []), d]));
  return [...groups].flatMap(([itemId, rows]) => {
    const sale = db.sales.find((v) => v.id === rows[0]!.saleId);
    const item = sale?.items.find((i) => i.id === itemId);
    if (!sale?.confirmed || !item?.package) return [];
    const usableUntil = packageDeadline(s, rows[0]!);
    const timing = rows.map((d) => ({
      position: d.package!.position,
      doseIndex: d.doseIndex,
      intervalDays: packageVersion(s, d)?.items.find((i) => i.position === d.package!.position)?.intervalDays ?? null,
      appliedAt:
        applicationsStore.applications.find((a) => a.entitlementId === d.id && !a.reversed)?.applied.at ?? null,
    }));
    const due = C.packageDueDates(sale.confirmed.at, timing);
    const doses = rows
      .map((d, index): C.PatientPackageDose => {
        const a = applicationsStore.applications.find((a) => a.entitlementId === d.id && !a.reversed);
        const scheduled = agenda
          .filter(
            (a) =>
              C.APPOINTMENT_ACTIVE_STATUSES.includes(a.status) &&
              a.items.some((i) => i.entitlementId === d.id && i.status === "open"),
          )
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
        return {
          entitlementId: d.id,
          vaccineId: d.vaccineId,
          vaccineName: d.vaccineName,
          position: d.package!.position,
          doseIndex: d.doseIndex,
          vaccineDoses: d.package!.vaccineDoses,
          status: a ? "applied" : d.status,
          dueAt: due[index]!,
          expired: open(d) && !a && usableUntil !== null && day(s, sale.unitId) > usableUntil,
          scheduled: scheduled
            ? {
                appointmentId: scheduled.id,
                startsAt: scheduled.startsAt,
                unit: { id: scheduled.unitId, name: s.units.find((u) => u.id === scheduled.unitId)?.name ?? "Unidade" },
              }
            : null,
          application: a
            ? {
                applicationId: a.id,
                appliedAt: a.applied.at,
                dose: a.dose,
                unit: a.unit,
                lot: { id: a.lot.id, number: a.lot.number },
                professional: { userId: a.applied.userId ?? fail("resource.not_found"), name: a.applied.name },
              }
            : null,
          cancelledAt: d.cancelledAt,
        };
      })
      .sort((a, b) => a.position - b.position || a.doseIndex - b.doseIndex);
    const available = doses.filter((d) => ["pending", "scheduled", "reserved", "expired"].includes(d.status));
    const next = available
      .filter((d) => d.scheduled)
      .sort((a, b) => a.scheduled!.startsAt.localeCompare(b.scheduled!.startsAt))[0]?.scheduled;
    const predicted = available.filter((d) => !d.expired).sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0];
    const siblings = [...sale.items].sort((a, b) => a.id.localeCompare(b.id));
    const weights = siblings.map((i) => cents(i.total));
    const net = cents(sale.paidTotal) - cents(sale.refundedTotal) - cents(sale.refundPendingTotal);
    const share = (value: bigint) =>
      C.allocateLargestRemainder(max0(value), weights)[siblings.findIndex((i) => i.id === item.id)] ?? 0n;
    const paid = share(net);
    const toReceive = share(cents(sale.total) - net);
    return [
      {
        saleId: sale.id,
        saleNumber: sale.number!,
        saleItemId: itemId,
        soldUnit: { id: sale.unitId, name: sale.unitName },
        sold: sale.confirmed,
        payer: sale.payer,
        packageId: item.itemId,
        packageName: item.itemName,
        versionNumber: item.package.versionNumber,
        usableUntil,
        contracted: doses.length,
        applied: doses.filter((d) => d.status === "applied").length,
        available: available.length,
        cancelled: doses.filter((d) => d.status === "cancelled").length,
        nextReturn: next
          ? { kind: "scheduled", at: next.startsAt, unit: next.unit }
          : predicted
            ? { kind: "due", at: predicted.dueAt, unit: null }
            : null,
        total: item.total,
        paid: money(paid),
        toReceive: money(toReceive),
        doses,
      },
    ];
  });
}
export function createPackageReads(
  s: C.SessionContext,
): Pick<PackagesData, "pricing" | "statement" | "report" | "demand"> {
  const db = () => getCommerceStore(s);
  const expiry = (d: C.DoseEntitlement) => {
    const end = packageDeadline(s, d);
    return !!end && end < day(s, d.soldUnitId);
  };
  return {
    async pricing(id, unitId) {
      check(s, ["packages.read"], unitId);
      const p = db().packages.find((p) => p.id === id) ?? fail("resource.not_found");
      const price = (kind: C.SaleItemKind, id: string) => {
        try {
          return currentPrice(db(), s, unitId, kind, id).price;
        } catch {
          return null;
        }
      };
      const items = p.current.items.map((i) => {
        const unitPrice = price("vaccine", i.vaccineId);
        return {
          position: i.position,
          vaccineId: i.vaccineId,
          vaccineName: i.vaccineName,
          doses: i.doses,
          unitPrice,
          subtotal: unitPrice === null ? null : money(cents(unitPrice) * BigInt(i.doses)),
        };
      });
      const listTotal = items.every((i) => i.subtotal !== null)
        ? money(items.reduce((n, i) => n + cents(i.subtotal!), 0n))
        : null;
      const packagePrice = price("package", id);
      const discount =
        listTotal !== null && packagePrice !== null ? money(max0(cents(listTotal) - cents(packagePrice))) : null;
      return C.VaccinePackagePricingSchema.parse({
        packageId: id,
        unitId,
        versionNumber: p.current.number,
        items,
        listTotal,
        packagePrice,
        discount,
        discountPercent:
          discount !== null && listTotal !== null
            ? C.effectiveDiscountPercent(cents(discount), cents(listTotal))
            : null,
      });
    },
    async statement(personId, unitId) {
      check(s, ["sales.read", "applications.write"], unitId);
      parse(C.UuidSchema, personId);
      const from =
        db()
          .sales.filter((v) => v.confirmed)
          .map((v) => day(s, v.unitId, v.confirmed!.at))
          .sort()[0] ?? day(s);
      const agenda = await appointments(
        s,
        from,
        C.addDays(day(s), 366),
        s.units.map((u) => u.id),
      );
      packageReadControls.reads.push(personId);
      const items = statementRows(s, personId, unitId, agenda).map((p) => {
        const visible = has(s, ["sales.read"], p.soldUnit.id);
        const canAgenda = (id: string) => has(s, ["appointments.read"], unitId) && has(s, ["appointments.read"], id);
        const doses = p.doses.map((d) => ({
          ...d,
          ...(d.scheduled && !canAgenda(d.scheduled.unit.id) ? { scheduled: null, scheduledRestricted: true } : {}),
          ...(d.application && d.application.unit.id !== unitId && !has(s, ["applications.read"], d.application.unit.id)
            ? { application: null, applicationRestricted: true }
            : {}),
        }));
        return {
          ...p,
          doses,
          ...(visible
            ? {}
            : { total: null, paid: null, toReceive: null, payer: null, sold: { ...p.sold, userId: null, name: "" } }),
          ...(p.nextReturn?.unit && !canAgenda(p.nextReturn.unit.id) ? { nextReturn: null } : {}),
        };
      });
      return C.PatientPackageListSchema.parse({ personId, unitId, items });
    },
    async report(input) {
      const q = parse(C.PackageReportQuerySchema, input);
      period(q);
      check(s, ["sales.read", "reports.read"], q.unitId);
      const from =
        db()
          .sales.filter((v) => v.confirmed)
          .map((v) => day(s, v.unitId, v.confirmed!.at))
          .sort()[0] ?? q.from;
      const agenda = await appointments(
        s,
        from,
        C.addDays(day(s), 366),
        s.units.map((u) => u.id),
      );
      const people = [
        ...new Set(db().entitlements.flatMap((d) => (d.package && d.beneficiary ? [d.beneficiary.personId] : []))),
      ];
      const packages = people
        .flatMap((id) => statementRows(s, id, q.unitId, agenda))
        .filter(
          (p) =>
            (!q.packageId || p.packageId === q.packageId) &&
            (!q.vaccineId || p.doses.some((d) => d.vaccineId === q.vaccineId)),
        );
      const zero = () => ({ applied: 0, pending: 0, scheduled: 0, expired: 0 });
      const result: C.PackageReport = {
        ...q,
        packageId: q.packageId ?? null,
        vaccineId: q.vaccineId ?? null,
        sold: { packages: 0, total: "0.00", received: "0.00", toReceive: "0.00" },
        doses: zero(),
        toCall: { people: 0, doses: 0 },
        byPackage: [],
        byVaccine: [],
      };
      const called = new Set<string>();
      for (const p of packages) {
        let group = result.byPackage.find((v) => v.packageId === p.packageId);
        if (!group) {
          group = {
            packageId: p.packageId,
            packageName: p.packageName,
            sold: 0,
            total: "0.00",
            received: "0.00",
            toReceive: "0.00",
            doses: zero(),
          };
          result.byPackage.push(group);
        }
        const soldOn = day(s, q.unitId, p.sold.at);
        if (p.soldUnit.id === q.unitId && soldOn >= q.from && soldOn <= q.to) {
          result.sold.packages++;
          group.sold++;
          for (const [key, value] of [
            ["total", p.total],
            ["received", p.paid],
            ["toReceive", p.toReceive],
          ] as const) {
            result.sold[key] = money(cents(result.sold[key]) + cents(value));
            group[key] = money(cents(group[key]) + cents(value));
          }
        }
        for (const d of p.doses.filter((d) => !q.vaccineId || d.vaccineId === q.vaccineId)) {
          let vaccine = result.byVaccine.find((v) => v.vaccineId === d.vaccineId);
          if (!vaccine) {
            vaccine = { vaccineId: d.vaccineId, vaccineName: d.vaccineName, doses: zero() };
            result.byVaccine.push(vaccine);
          }
          let key: keyof C.PackageReport["doses"] | undefined;
          if (
            d.application?.unit.id === q.unitId &&
            day(s, q.unitId, d.application.appliedAt) >= q.from &&
            day(s, q.unitId, d.application.appliedAt) <= q.to
          )
            key = "applied";
          else if (p.soldUnit.id === q.unitId && ["pending", "scheduled", "reserved", "expired"].includes(d.status))
            key = d.expired
              ? "expired"
              : d.scheduled || ["scheduled", "reserved"].includes(d.status)
                ? "scheduled"
                : "pending";
          if (key) {
            result.doses[key]++;
            group.doses[key]++;
            vaccine.doses[key]++;
          }
          if (key === "pending" && day(s, q.unitId, d.dueAt) <= q.to) {
            result.toCall.doses++;
            const person = db().entitlements.find((v) => v.id === d.entitlementId)?.beneficiary?.personId;
            if (person) called.add(person);
          }
        }
      }
      result.toCall.people = called.size;
      return C.PackageReportSchema.parse(result);
    },
    async demand(input) {
      const q = parse(C.PackageDemandQuerySchema, input);
      period(q);
      const codes: C.PermissionCode[] = ["stock.read", "sales.read", "reports.read"];
      if (q.unitId) check(s, codes, q.unitId);
      const unitIds = s.units.filter((u) => (!q.unitId || u.id === q.unitId) && has(s, codes, u.id)).map((u) => u.id);
      if (!unitIds.length) fail("access.forbidden");
      const agenda = (await appointments(s, q.from, q.to, unitIds)).filter((a) =>
        C.APPOINTMENT_ACTIVE_STATUSES.includes(a.status),
      );
      const stock = unitIds.flatMap((id) => balances(getStockState(s), s, id));
      const result: C.PackageDemand = { from: q.from, to: q.to, unitIds, items: [] };
      const entry = (vaccineId: string, vaccineName: string) => {
        let row = result.items.find((r) => r.vaccineId === vaccineId);
        if (!row) {
          row = {
            vaccineId,
            vaccineName,
            toDeliver: { packages: 0, single: 0 },
            scheduled: 0,
            stock: unitIds.map((unitId) => ({
              unitId,
              unitName: s.units.find((u) => u.id === unitId)!.name,
              available: stock
                .filter((b) => b.unitId === unitId && b.lot.product.vaccineId === vaccineId && !b.expired)
                .reduce((n, b) => n + b.available, 0),
            })),
            missingForScheduled: 0,
          };
          result.items.push(row);
        }
        return row;
      };
      for (const d of db().entitlements.filter(
        (d) =>
          unitIds.includes(d.soldUnitId) &&
          open(d) &&
          !applicationsStore.applications.some((a) => a.entitlementId === d.id && !a.reversed) &&
          (!d.package || !expiry(d)) &&
          (!q.vaccineId || d.vaccineId === q.vaccineId),
      ))
        entry(d.vaccineId, d.vaccineName).toDeliver[d.package ? "packages" : "single"]++;
      for (const a of agenda)
        for (const i of a.items.filter((i) => i.status === "open" && (!q.vaccineId || i.vaccine.id === q.vaccineId)))
          entry(i.vaccine.id, i.vaccine.name).scheduled++;
      for (const row of result.items) {
        const reserved = agenda
          .flatMap((a) => a.items)
          .filter((i) => i.status === "open" && i.vaccine.id === row.vaccineId && i.reservation).length;
        row.missingForScheduled = Math.max(
          0,
          row.scheduled - reserved - row.stock.reduce((n, b) => n + b.available, 0),
        );
      }
      return C.PackageDemandSchema.parse(result);
    },
  };
}
