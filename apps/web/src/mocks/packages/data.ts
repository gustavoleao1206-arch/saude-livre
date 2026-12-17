import { balances, getStockState } from "@/mocks/supplies/stock-state";
import { currentPrice, discountLimit } from "@/mocks/commerce/store";
import { createPackageReads } from "./reads";
import * as C from "@sl/contracts";
import type { PackagesData } from "@/features/packages/data";
import { getSuppliesStore } from "@/mocks/supplies/store";
import {
  atomic,
  authorize,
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
import { requestBase } from "@/mocks/commerce/sale-rules";
export function createPackagesMock(s: C.SessionContext): PackagesData {
  const db = () => getCommerceStore(s);
  const unique = (name: string, key?: string) => {
    if (db().packages.some((p) => p.id !== key && C.normalizeCatalogName(p.name) === C.normalizeCatalogName(name)))
      fail("package.name_duplicate", "name");
  };
  const composition = (
    items: C.VaccinePackageItemRequest[],
    number: number,
    usageMonths: number | null = null,
    unitIds: string[] = [],
  ): C.VaccinePackageVersion => ({
    id: id(),
    number,
    created: stamp(s),
    totalDoses: items.reduce((n, i) => n + i.doses, 0),
    usageMonths,
    units: unitIds.map((key, index) => {
      const u = s.units.find((u) => u.id === key);
      if (!u) fail("validation_failed", `unitIds.${index}`, "Selecione uma unidade ativa da rede.");
      return { id: u.id, name: u.name };
    }),
    items: items.map((i, index) => {
      const v = getSuppliesStore(s).vaccines.find((v) => v.id === i.vaccineId);
      if (!v || v.status !== "active" || !v.cardGroup)
        fail("validation_failed", `items.${index}.vaccineId`, "Selecione uma vacina ativa com linha do cartão.");
      return {
        ...i,
        intervalDays: i.intervalDays ?? null,
        position: index + 1,
        vaccineName: v.name,
        cardGroup: v.cardGroup,
      };
    }),
  });
  const touch = (p: C.VaccinePackageDetail) => {
    p.version++;
    p.updatedAt = now();
    return p;
  };
  const status = async (key: string, input: C.VaccinePackageStatusRequest, value: C.ActiveStatus) => {
    await authorize(s, "packages.manage", true);
    const v = parse(C.VaccinePackageStatusRequestSchema, input);
    return atomic(db(), () => {
      const p = find(db().packages, key);
      version(p, v);
      p.status = value;
      return touch(p);
    });
  };
  return {
    async offers(unitId) {
      await authorize(s, "packages.read");
      unit(s, unitId, "packages.read");
      const stock = balances(getStockState(s), s, unitId);
      const price = (kind: C.SaleItemKind, key: string) => {
        try {
          return currentPrice(db(), s, unitId, kind, key);
        } catch {
          return null;
        }
      };
      return C.PackageOfferBookSchema.parse({
        unitId,
        asOf: now(),
        discountLimitPercent: discountLimit(db(), s, unitId),
        termId: db().packageTerms.find((t) => t.current)?.id ?? null,
        vaccines: getSuppliesStore(s)
          .vaccines.filter((v) => v.cardGroup && v.status === "active")
          .map((v) => ({
            id: v.id,
            name: v.name,
            price: price("vaccine", v.id)?.price ?? null,
            available: stock
              .filter((b) => b.lot.product.vaccineId === v.id && !b.expired)
              .reduce((sum, b) => sum + b.available, 0),
            cost: null,
            costAt: null,
          })),
        packages: db()
          .packages.filter((p) => p.status === "active")
          .map(({ id }) => {
            const p = price("package", id);
            return { id, price: p?.price ?? null, source: p?.source ?? null, validFrom: p?.validFrom ?? null };
          }),
      });
    },
    async list(input) {
      await authorize(s, "packages.read");
      const q = parse(C.VaccinePackageListQuerySchema, input);
      return page(
        db()
          .packages.filter(
            (p) =>
              (!q.status || p.status === q.status) &&
              (!q.q || C.normalizeCatalogName(p.name).includes(C.normalizeCatalogName(q.q))),
          )
          .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
        q,
      );
    },
    async get(key) {
      await authorize(s, "packages.read");
      return clone(find(db().packages, key));
    },
    async create(input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.VaccinePackageCreateRequestSchema, input);
      return atomic(db(), () => {
        unique(v.name);
        const current = composition(v.items, 1, v.usageMonths, v.unitIds);
        const p = C.VaccinePackageDetailSchema.parse({
          ...v,
          id: id(),
          current,
          versions: [current],
          version: 1,
          status: "active",
          createdAt: now(),
          updatedAt: now(),
        });
        db().packages.push(p);
        return p;
      });
    },
    async update(key, input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.VaccinePackageUpdateRequestSchema, input);
      return atomic(db(), () => {
        const p = find(db().packages, key);
        version(p, v);
        unique(v.name, key);
        Object.assign(p, v);
        return touch(p);
      });
    },
    async createVersion(key, input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.VaccinePackageVersionCreateRequestSchema, input);
      return atomic(db(), () => {
        const p = find(db().packages, key);
        version(p, v);
        const next = composition(v.items, p.current.number + 1, v.usageMonths, v.unitIds);
        const shape = (rows: C.VaccinePackageItem[]) => rows.map((i) => [i.vaccineId, i.doses, i.intervalDays]);
        if (
          JSON.stringify(shape(next.items)) === JSON.stringify(shape(p.current.items)) &&
          next.usageMonths === p.current.usageMonths &&
          JSON.stringify(next.units.map((u) => u.id).sort()) === JSON.stringify(p.current.units.map((u) => u.id).sort())
        )
          fail("validation_failed", "items", "Mude a composição ou as condições antes de salvar uma nova versão.");
        p.current = next;
        p.versions.unshift(next);
        return touch(p);
      });
    },
    deactivate: (key, input) => status(key, input, "inactive"),
    reactivate: (key, input) => status(key, input, "active"),
    async terms() {
      await authorize(s, "packages.read");
      return clone({
        items: db()
          .packageTerms.filter((t) => t.status === "published" || s.networkPermissions.includes("packages.manage"))
          .sort((a, b) => b.version - a.version),
      });
    },
    async draftTerm(input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.PackageTermDraftRequestSchema, input);
      return atomic(db(), () => {
        const term: C.PackageTerm = {
          id: id(),
          version: Math.max(0, ...db().packageTerms.map((t) => t.version)) + 1,
          status: "draft",
          current: false,
          body: v.body,
          created: stamp(s),
          published: null,
        };
        db().packageTerms.push(term);
        return term;
      });
    },
    async publishTerm(key) {
      await authorize(s, "packages.manage", true);
      return atomic(db(), () => {
        const t = find(db().packageTerms, key);
        if (t.status !== "draft") fail("validation_failed", "body", "Este termo já foi publicado e não pode mudar.");
        t.status = "published";
        t.published = stamp(s);
        const latest = Math.max(
          ...db()
            .packageTerms.filter((v) => v.status === "published")
            .map((v) => v.version),
        );
        db().packageTerms.forEach((v) => {
          v.current = v.status === "published" && v.version === latest;
        });
        return t;
      });
    },
    async swapOptions(entitlementId) {
      await authorize(s, "sales.write");
      const dose = find(db().entitlements, entitlementId);
      unit(s, dose.soldUnitId, "sales.write", false);
      if (!dose.package) fail("validation_failed", "id", "Esta dose não é de pacote");
      const vaccines = getSuppliesStore(s).vaccines;
      const { cardGroup } = find(vaccines, dose.vaccineId);
      return C.PackageSwapOptionsSchema.parse({
        entitlementId,
        cardGroup,
        items: cardGroup
          ? vaccines
              .filter((v) => v.status === "active" && v.cardGroup === cardGroup && v.id !== dose.vaccineId)
              .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))
              .map((v) => ({ vaccineId: v.id, vaccineName: v.name }))
          : [],
      });
    },
    async requestSwap(saleId, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SalePackageSwapRequestSchema, input);
      return atomic(db(), () => {
        const sale = find(db().sales, saleId);
        unit(s, sale.unitId, "sales.write", false);
        version(sale, v);
        if (sale.status !== "confirmed") fail("sale.invalid_transition");
        if (sale.requests.some((r) => r.status === "pending")) fail("sale.request_pending");
        const dose = db().entitlements.find((d) => d.id === v.entitlementId && d.saleId === saleId);
        if (!dose?.package || dose.status !== "pending") fail("sale.entitlement_not_cancellable", "entitlementId");
        const from = find(getSuppliesStore(s).vaccines, dose.vaccineId),
          to = find(getSuppliesStore(s).vaccines, v.vaccineId);
        if (to.status !== "active" || to.id === from.id)
          fail("validation_failed", "vaccineId", "Selecione outra vacina ativa.");
        if (!from.cardGroup || from.cardGroup !== to.cardGroup) fail("package.swap_other_line", "vaccineId");
        const r = requestBase(s, sale, "package_swap");
        r.reason = v.reason;
        r.swap = {
          entitlementId: dose.id,
          fromVaccineId: from.id,
          fromVaccineName: from.name,
          toVaccineId: to.id,
          toVaccineName: to.name,
        };
        sale.requests.push(r);
        return r;
      });
    },
    async duplicate(key, input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.VaccinePackageDuplicateRequestSchema, input);
      return atomic(db(), () => {
        unique(v.name);
        const source = find(db().packages, key);
        const current = composition(
          source.current.items,
          1,
          source.current.usageMonths,
          source.current.units.map((u) => u.id),
        );
        const copy = C.VaccinePackageDetailSchema.parse({
          ...source,
          id: id(),
          name: v.name,
          status: "active",
          version: 1,
          current,
          versions: [current],
          createdAt: now(),
          updatedAt: now(),
        });
        db().packages.push(copy);
        return copy;
      });
    },
    ...createPackageReads(s),
  };
}
