import * as C from "@sl/contracts";
import type { CompaniesData } from "@/features/companies/data";
import {
  atomic,
  authorize,
  clone,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  itemName,
  matches,
  money,
  cents,
  now,
  page,
  parse,
  stamp,
  unit,
  version,
  type CommerceStore,
} from "./store";

export const emptyAddress: C.Address = {
  postalCode: null,
  street: null,
  number: null,
  complement: null,
  district: null,
  city: null,
  uf: null,
};
export function contractView(db: CommerceStore, s: C.SessionContext, r: C.CompanyContract) {
  return parse(C.CompanyContractSchema, {
    ...r,
    company: find(db.companies, r.company.id),
    inForce: C.isContractInForce(r, day(s, r.unitId)),
    salesCount: db.sales.filter(
      (v) => v.company?.contractId === r.id && ["awaiting_approval", "confirmed", "cancelled"].includes(v.status),
    ).length,
  });
}
export function saleContract(
  db: CommerceStore,
  s: C.SessionContext,
  key: string,
  unitId: string,
  requireAccess = true,
) {
  if (
    requireAccess &&
    !s.networkPermissions.includes("companies.read") &&
    (s.activeUnitId !== unitId || !s.permissions.includes("companies.read"))
  )
    fail("access.forbidden");
  const r = db.contracts.find((c) => c.id === key) ?? fail("validation_failed", "contractId");
  if (r.unitId !== unitId) fail("validation_failed", "contractId", "Selecione um contrato desta unidade.");
  if (find(db.companies, r.company.id).status !== "active") fail("company.inactive", "contractId");
  if (!C.isContractInForce(r, day(s, unitId)))
    fail("contract.inactive", "contractId", "O contrato precisa estar ativo e vigente no dia da unidade.");
  return contractView(db, s, r);
}
export function createCompaniesMock(s: C.SessionContext): CompaniesData {
  const db = () => getCommerceStore(s);
  const manage = () => authorize(s, "companies.manage", true);
  const companyView = (r: C.ClientCompany) =>
    parse(C.ClientCompanySchema, {
      ...r,
      activeContracts: db().contracts.filter((c) => c.company.id === r.id && c.status === "active").length,
      contact: s.networkPermissions.includes("companies.manage") ? r.contact : null,
      contactHidden: !s.networkPermissions.includes("companies.manage"),
    });
  const get = (key: string) => {
    const r = find(db().contracts, key);
    unit(s, r.unitId, "companies.read", false);
    return r;
  };
  const prices = (p: C.CompanyContractPriceInput[]) =>
    p.map((v, i) => {
      let name: string;
      try {
        name = itemName(db(), s, v.itemKind, v.itemId);
      } catch {
        fail("validation_failed", `prices.${i}.itemId`, "Selecione uma vacina ou um serviço ativo.");
      }
      return { ...v, itemName: name, price: money(cents(v.price)) };
    });
  const status = async (key: string, input: C.VersionedRequest, value: C.ActiveStatus) => {
    await manage();
    const v = parse(C.VersionedRequestSchema, input);
    return atomic(db(), () => {
      const r = find(db().companies, key);
      version(r, v);
      if (r.status !== value) {
        r.status = value;
        r.version++;
        r.updatedAt = now();
      }
      return companyView(r);
    });
  };
  const transition = async (
    key: string,
    input: C.VersionedRequest | C.CompanyContractReasonRequest,
    to: "active" | "ended" | "cancelled",
  ) => {
    await manage();
    const v =
      to === "active" ? parse(C.VersionedRequestSchema, input) : parse(C.CompanyContractReasonRequestSchema, input);
    return atomic(db(), () => {
      const r = get(key);
      version(r, v);
      if (
        !(to === "active"
          ? r.status === "draft"
          : to === "ended"
            ? r.status === "active"
            : ["draft", "active"].includes(r.status))
      )
        fail(
          "contract.invalid_transition",
          undefined,
          "Somente rascunhos podem ser ativados ou editados; somente contratos ativos podem ser encerrados.",
        );
      if (to === "active") {
        if (!r.prices.length) fail("contract.prices_required", "prices");
        if (find(db().companies, r.company.id).status !== "active") fail("company.inactive", "companyId");
        r.activated = stamp(s);
      } else if (to === "ended") r.ended = { ...stamp(s), reason: (v as C.CompanyContractReasonRequest).reason };
      else {
        if (contractView(db(), s, r).salesCount) fail("contract.has_sales");
        r.cancelled = { ...stamp(s), reason: (v as C.CompanyContractReasonRequest).reason };
      }
      r.status = to;
      r.version++;
      r.updatedAt = now();
      return contractView(db(), s, r);
    });
  };
  return {
    async companies(input) {
      await authorize(s, "companies.read");
      const { q: text, ...filters } = input;
      const q = parse(C.ClientCompanyListQuerySchema, filters);
      return page(
        db()
          .companies.filter(
            (r) =>
              (!q.status || r.status === q.status) &&
              (!text ||
                matches(text, r.corporateName) ||
                matches(text, r.tradeName ?? "") ||
                (!!C.normalizeCnpj(text) && r.cnpj.includes(C.normalizeCnpj(text)))),
          )
          .sort((a, b) => a.corporateName.localeCompare(b.corporateName) || a.id.localeCompare(b.id))
          .map((r) => parse(C.ClientCompanyListItemSchema, r)),
        q,
      );
    },
    async company(key) {
      await authorize(s, "companies.read");
      const r = find(db().companies, key);
      if (s.networkPermissions.includes("companies.manage") && r.contact)
        db().audit.push({ action: "client_company.contact_viewed", refId: key, actor: stamp(s) });
      return companyView(r);
    },
    async createCompany(input) {
      await manage();
      const v = parse(C.ClientCompanyCreateRequestSchema, input);
      return atomic(db(), () => {
        if (db().companies.some((r) => r.cnpj === v.cnpj)) fail("company.cnpj_duplicate", "cnpj");
        const r = parse(C.ClientCompanySchema, {
          ...v,
          id: id(),
          address: { ...emptyAddress, ...v.address },
          contact: [v.contactName, v.contactEmail, v.contactPhone].some(Boolean)
            ? { name: v.contactName, email: v.contactEmail, phone: v.contactPhone }
            : null,
          contactHidden: false,
          activeContracts: 0,
          status: "active",
          version: 1,
          createdAt: now(),
          updatedAt: now(),
        });
        db().companies.push(r);
        return companyView(r);
      });
    },
    async updateCompany(key, input) {
      await manage();
      const v = parse(C.ClientCompanyUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = find(db().companies, key);
        version(r, v);
        const next = {
          ...r,
          ...v,
          address: v.address === undefined ? r.address : { ...emptyAddress, ...v.address },
          contact: {
            name: v.contactName === undefined ? (r.contact?.name ?? null) : v.contactName,
            email: v.contactEmail === undefined ? (r.contact?.email ?? null) : v.contactEmail,
            phone: v.contactPhone === undefined ? (r.contact?.phone ?? null) : v.contactPhone,
          },
        };
        const candidate = parse(C.ClientCompanySchema, next);
        const comparable = (c: C.ClientCompany) =>
          JSON.stringify({ ...c, contact: c.contact && Object.values(c.contact).some(Boolean) ? c.contact : null });
        if (comparable(candidate) === comparable(r))
          fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        Object.assign(r, { ...candidate, version: r.version + 1, updatedAt: now() });
        return companyView(r);
      });
    },
    deactivateCompany: (k, v) => status(k, v, "inactive"),
    reactivateCompany: (k, v) => status(k, v, "active"),
    async contracts(input) {
      await authorize(s, "companies.read");
      const q = parse(C.CompanyContractListQuerySchema, input);

      return page(
        db()
          .contracts.filter(
            (r) =>
              (s.networkPermissions.includes("companies.read") || r.unitId === s.activeUnitId) &&
              (!q.unitId || r.unitId === q.unitId) &&
              (!q.companyId || r.company.id === q.companyId) &&
              (!q.status || r.status === q.status),
          )
          .sort((a, b) => b.number - a.number)
          .map((r) => parse(C.CompanyContractListItemSchema, contractView(db(), s, r))),
        q,
      );
    },
    async contract(key) {
      await authorize(s, "companies.read");
      return contractView(db(), s, get(key));
    },
    async createContract(input) {
      await manage();
      const v = parse(C.CompanyContractCreateRequestSchema, input);
      return atomic(db(), () => {
        const company = db().companies.find((c) => c.id === v.companyId) ?? fail("validation_failed", "companyId");
        if (company.status !== "active") fail("company.inactive", "companyId");
        const u = unit(s, v.unitId, "companies.manage");
        const r = parse(C.CompanyContractSchema, {
          ...v,
          id: id(),
          number: Math.max(0, ...db().contracts.map((r) => r.number)) + 1,
          company,
          unitName: u.name,
          inForce: false,
          status: "draft",
          salesCount: 0,
          version: 1,
          withholding: null,
          createdAt: now(),
          updatedAt: now(),
          created: stamp(s),
          activated: null,
          ended: null,
          cancelled: null,
          lateFinePercent: money(cents(v.lateFinePercent)),
          lateInterestPercent: money(cents(v.lateInterestPercent)),
          prices: prices(v.prices),
        });
        db().contracts.push(r);
        return clone(r);
      });
    },
    async updateContract(key, input) {
      await manage();
      const v = parse(C.CompanyContractUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        version(r, v);
        if (r.status !== "draft") fail("contract.invalid_transition");
        const next = { ...r, ...v };
        const priceKey = (list: readonly C.CompanyContractPriceInput[]) =>
          list
            .map((p) => `${p.itemKind}:${p.itemId}:${money(cents(p.price))}`)
            .sort()
            .join("|");
        const changed = Object.entries(v).some(([key, value]) => {
          if (key === "version") return false;
          if (key === "prices") return priceKey(v.prices ?? []) !== priceKey(r.prices);
          if (key === "lateFinePercent" || key === "lateInterestPercent") return money(cents(String(value))) !== r[key];
          return value !== r[key as keyof C.CompanyContract];
        });
        if (!changed) fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        if (next.endsOn && next.endsOn < next.startsOn)
          fail("validation_failed", "endsOn", "O fim deve ser igual ou posterior ao início.");
        const u = unit(s, next.unitId, "companies.manage");
        Object.assign(
          r,
          parse(C.CompanyContractSchema, {
            ...next,
            unitName: u.name,
            prices: v.prices ? prices(v.prices) : r.prices,
            lateFinePercent: money(cents(next.lateFinePercent)),
            lateInterestPercent: money(cents(next.lateInterestPercent)),
            version: r.version + 1,
            updatedAt: now(),
          }),
        );
        return contractView(db(), s, r);
      });
    },
    async updateWithholding(key, input) {
      await manage();
      const v = parse(C.ContractWithholdingUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        if (!["draft", "active"].includes(r.status))
          fail("contract.invalid_transition", undefined, "Contrato encerrado ou cancelado não muda a retenção.");
        const rates = Object.fromEntries(
          C.CONTRACT_WITHHOLDING_TAXES.map((tax) => [tax, money(cents(v.rates[tax]))]),
        ) as C.ContractWithholdingRates;
        const next = { sphere: v.sphere, onSite: v.onSite, rates, reason: v.reason };
        if (
          r.withholding &&
          JSON.stringify({ ...next, recorded: r.withholding.recorded }) === JSON.stringify(r.withholding)
        )
          fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        r.withholding = { ...next, recorded: stamp(s) };
        return contractView(db(), s, r);
      });
    },
    activateContract: (k, v) => transition(k, v, "active"),
    endContract: (k, v) => transition(k, v, "ended"),
    cancelContract: (k, v) => transition(k, v, "cancelled"),
  };
}
