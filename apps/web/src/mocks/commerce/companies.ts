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
import { createImportsMock } from "./contract-imports";
import {
  approveAmendment,
  contractDefaults,
  currentTable,
  inlinePrices,
  priceItemRows,
  rejectAmendment,
  storedTerms,
} from "./contract-terms";

export const emptyAddress: C.Address = {
  postalCode: null,
  street: null,
  number: null,
  complement: null,
  district: null,
  city: null,
  uf: null,
};
const isDraftAuthor = (db: CommerceStore, s: C.SessionContext, r: C.CompanyContract) =>
  [r.created.userId, ...(db.contractEditors[r.id] ?? [])].includes(s.user.id);
export function contractView(db: CommerceStore, s: C.SessionContext, r: C.CompanyContract) {
  const today = day(s, r.unitId);
  const current = currentTable(r, today);
  return parse(C.CompanyContractSchema, {
    ...r,
    company: find(db.companies, r.company.id),
    inForce: C.isContractInForce(r, today),
    validity: C.contractValidity(r, today),
    externalNumber: r.terms.externalNumber,
    payer: r.terms.payer,
    prices: inlinePrices(current, r.unitId),
    priceTables: r.priceTables.map((t) => ({ ...t, current: t === current })),
    amendments: r.amendments.map((a) => ({
      ...a,
      canApprove:
        a.status === "pending" && a.created.userId !== s.user.id && s.networkPermissions.includes("companies.manage"),
    })),
    deadlines: C.contractDeadlines({ ...r.terms, status: r.status, startsOn: r.startsOn, endsOn: r.endsOn }, today),
    activationNeedsOther: r.status === "draft" && isDraftAuthor(db, s, r),
    salesCount: db.sales.filter(
      (v) =>
        (v.company?.contractId === r.id || v.agreement?.contractId === r.id) &&
        ["awaiting_approval", "confirmed", "cancelled"].includes(v.status),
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
  if (!r.units.some((u) => u.id === unitId))
    fail("validation_failed", "contractId", "Selecione um contrato desta unidade.");
  if (find(db.companies, r.company.id).status !== "active") fail("company.inactive", "contractId");
  if (!C.isContractInForce(r, day(s, unitId)))
    fail("contract.inactive", "contractId", "O contrato precisa estar ativo e vigente no dia da unidade.");
  return contractView(db, s, r);
}
const expiring = (s: C.SessionContext, c: Pick<C.CompanyContract, "status" | "startsOn" | "endsOn" | "unitId">) => {
  const today = day(s, c.unitId);
  return C.isContractInForce(c, today) && !!c.endsOn && c.endsOn <= C.addDays(today, C.CONTRACT_EXPIRING_DAYS);
};
function documents(db: CommerceStore, belongs: (contractId: string) => boolean): C.ContractDocumentList {
  return clone({
    items: db.imports.flatMap((i) =>
      i.result && belongs(i.result.contractId)
        ? i.documents.map((d) => ({
            document: d.document,
            contractId: i.result!.contractId,
            contractNumber: i.result!.contractNumber,
            importId: i.id,
          }))
        : [],
    ),
    canOpen: true,
  });
}
function history(db: CommerceStore, belongs: (r: C.CompanyContract) => boolean, companyId?: string): C.CompanyHistory {
  const company = companyId ? find(db.companies, companyId) : null;
  const events = db.contracts
    .filter(belongs)
    .flatMap((r) =>
      (
        [
          ["Contrato de empresa criado", r.created],
          ["Contrato de empresa ativado", r.activated],
          ["Contrato de empresa encerrado", r.ended],
          ["Contrato de empresa cancelado", r.cancelled],
          ...r.amendments.flatMap((a) => [
            ["Aditivo do contrato lançado", a.created] as const,
            ["Aditivo do contrato aprovado", a.approved] as const,
            ["Aditivo do contrato recusado", a.rejected] as const,
          ]),
        ] as const
      ).flatMap(([action, by]) =>
        by ? [{ id: id(), at: by.at, action, contractNumber: r.number, userName: by.name }] : [],
      ),
    );
  return {
    items: [
      ...events,
      ...(company
        ? [{ id: id(), at: company.createdAt, action: "Empresa cadastrada", contractNumber: null, userName: null }]
        : []),
    ].sort((a, b) => b.at.localeCompare(a.at)),
  };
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
    if (!readable(r)) fail("resource.not_found");
    return r;
  };
  /** A lista do cadastro manual ou a tabela completa, com pacote e preço por unidade. */
  const table = (
    v: { prices?: C.CompanyContractPriceInput[]; priceItems?: C.ContractPriceItemInput[] },
    validFrom: string,
  ): C.ContractPriceTable =>
    parse(C.ContractPriceTableSchema, {
      sequence: v.priceItems ? 1 : 0,
      validFrom,
      validTo: null,
      status: "draft",
      origin: "manual",
      current: false,
      items: priceItemRows(db(), s, v.priceItems ?? v.prices ?? [], v.priceItems ? "priceItems" : "prices"),
      created: stamp(s),
      approved: null,
    });
  const served = (main: string, ids: readonly string[] = []) =>
    [...new Set([main, ...ids])].map((key) => {
      const u = unit(s, key, "companies.manage");
      return { id: u.id, name: u.name };
    });
  const readable = (r: C.CompanyContract) =>
    s.networkPermissions.includes("companies.read") || r.units.some((u) => u.id === s.activeUnitId);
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
        if (!r.priceTables.some((t) => t.items.length)) fail("contract.prices_required", "prices");
        if (find(db().companies, r.company.id).status !== "active") fail("company.inactive", "companyId");
        if (isDraftAuthor(db(), s, r)) fail("contract.self_approval");
        r.activated = stamp(s);
        r.priceTables = r.priceTables.map((t) => ({ ...t, status: "approved", approved: stamp(s) }));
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
  const searchContracts = async (q: C.CompanyContractSearchRequestParsed) => {
    await authorize(s, "companies.read");
    return page(
      db()
        .contracts.filter(
          (r) =>
            readable(r) &&
            (!q.unitId || r.units.some((u) => u.id === q.unitId)) &&
            (!q.companyId || r.company.id === q.companyId) &&
            (!q.status || r.status === q.status),
        )
        .map((r) => contractView(db(), s, r))
        .filter(
          (r) =>
            (!q.validity || (q.validity === "expiring" ? expiring(s, r) : r.validity === q.validity)) &&
            (!q.q ||
              matches(q.q, r.company.corporateName) ||
              matches(q.q, r.company.tradeName ?? "") ||
              matches(q.q, r.externalNumber ?? "") ||
              String(r.number) === q.q.replace(/\D/g, "") ||
              (C.normalizeCnpj(q.q).length > 3 && r.company.cnpj.includes(C.normalizeCnpj(q.q)))),
        )
        .sort((a, b) => b.number - a.number)
        .map((r) => parse(C.CompanyContractListItemSchema, r)),
      q,
    );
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
              (!q.unitId ||
                db().contracts.some((c) => c.company.id === r.id && c.units.some((u) => u.id === q.unitId))) &&
              (!text ||
                matches(text, r.corporateName) ||
                matches(text, r.tradeName ?? "") ||
                (!!C.normalizeCnpj(text) && r.cnpj.includes(C.normalizeCnpj(text)))),
          )
          .sort((a, b) => a.corporateName.localeCompare(b.corporateName) || a.id.localeCompare(b.id))
          .map((r) => {
            const inForce = db()
              .contracts.filter((c) => c.company.id === r.id && readable(c))
              .filter((c) => C.isContractInForce(c, day(s, c.unitId)));
            return parse(C.ClientCompanyListItemSchema, {
              ...r,
              contractsInForce: inForce.length,
              nextEndsOn: inForce.flatMap((c) => c.endsOn ?? []).sort()[0] ?? null,
            });
          }),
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
    contracts: (input) => searchContracts(parse(C.CompanyContractListQuerySchema, input)),
    searchContracts: (input) => searchContracts(parse(C.CompanyContractSearchRequestSchema, input)),
    async summary(unitId) {
      await authorize(s, "companies.read");
      const list = db()
        .contracts.filter((c) => readable(c) && (!unitId || c.units.some((u) => u.id === unitId)))
        .filter((c) => C.isContractInForce(c, day(s, c.unitId)));
      return {
        activeCompanies: db().companies.filter(
          (c) =>
            c.status === "active" &&
            (!unitId || db().contracts.some((r) => r.company.id === c.id && r.units.some((u) => u.id === unitId))),
        ).length,
        contractsInForce: list.length,
        contractsExpiring: list.filter((c) => expiring(s, c)).length,
        importsToReview: s.networkPermissions.includes("companies.manage")
          ? db().imports.filter((i) => ["reading", "review"].includes(i.status)).length
          : null,
      };
    },
    async responsibles() {
      await manage();
      return { items: [{ userId: s.user.id, name: s.user.name }] };
    },
    async companyHistory(key) {
      await manage();
      find(db().companies, key);
      return history(db(), (r) => r.company.id === key, key);
    },
    async contractHistory(key) {
      await manage();
      get(key);
      return history(db(), (r) => r.id === key);
    },
    async companyDocuments(key) {
      await manage();
      const ids = new Set(db().contracts.flatMap((c) => (c.company.id === key ? [c.id] : [])));
      return documents(db(), (id) => ids.has(id));
    },
    async contractDocuments(key) {
      await manage();
      get(key);
      return documents(db(), (id) => id === key);
    },
    async setResponsible(key, input) {
      await manage();
      const v = parse(C.ContractResponsibleRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        r.terms.responsible = v.responsibleUserId ? { userId: v.responsibleUserId, name: s.user.name } : null;
        return contractView(db(), s, r);
      });
    },
    async approveAmendment(key, amendmentId, input) {
      await manage();
      const v = parse(C.ContractAmendmentApproveRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        version(r, v);
        approveAmendment(db(), s, r, amendmentId);
        return contractView(db(), s, r);
      });
    },
    async rejectAmendment(key, amendmentId, input) {
      await manage();
      const v = parse(C.ContractAmendmentRejectRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        version(r, v);
        rejectAmendment(db(), s, r, amendmentId, v.reason);
        return contractView(db(), s, r);
      });
    },
    ...createImportsMock(s),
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
        const { prices, priceItems, unitIds, terms, ...core } = v;
        const first = table({ prices, priceItems }, v.startsOn);
        const r = parse(C.CompanyContractSchema, {
          ...contractDefaults(u),
          ...core,
          id: id(),
          number: Math.max(0, ...db().contracts.map((r) => r.number)) + 1,
          company,
          units: served(u.id, unitIds),
          terms: storedTerms(s, C.DEFAULT_CONTRACT_TERMS, terms),
          priceTables: [first],
          prices: inlinePrices(first, u.id),
          createdAt: now(),
          updatedAt: now(),
          created: stamp(s),
          lateFinePercent: money(cents(v.lateFinePercent)),
          lateInterestPercent: money(cents(v.lateInterestPercent)),
        });
        db().contracts.push(r);
        return contractView(db(), s, r);
      });
    },
    async updateContract(key, input) {
      await manage();
      const v = parse(C.CompanyContractUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        version(r, v);
        if (r.status !== "draft") fail("contract.invalid_transition");
        const { prices, priceItems, unitIds, terms, ...core } = v;
        const next = { ...r, ...core };
        if (next.endsOn && next.endsOn < next.startsOn)
          fail("validation_failed", "endsOn", "O fim deve ser igual ou posterior ao início.");
        const u = unit(s, next.unitId, "companies.manage");
        const priceTables =
          prices || priceItems
            ? [table({ prices, priceItems }, next.startsOn)]
            : r.priceTables.map((t) => ({ ...t, validFrom: next.startsOn }));
        const candidate = parse(C.CompanyContractSchema, {
          ...next,
          unitName: u.name,
          units: served(u.id, unitIds ?? r.units.map((x) => x.id).filter((key) => key !== r.unitId)),
          terms: storedTerms(s, r.terms, terms),
          priceTables,
          prices: inlinePrices(priceTables[0] ?? null, u.id),
          lateFinePercent: money(cents(next.lateFinePercent)),
          lateInterestPercent: money(cents(next.lateInterestPercent)),
        });
        const comparable = (c: C.CompanyContract) =>
          JSON.stringify([
            { ...c, priceTables: null, prices: null },
            c.priceTables.flatMap((t) => t.items.map((i) => JSON.stringify(i))).sort(),
          ]);
        if (comparable(candidate) === comparable(r))
          fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        Object.assign(r, { ...candidate, version: r.version + 1, updatedAt: now() });
        db().contractEditors[r.id] = [...(db().contractEditors[r.id] ?? []), s.user.id];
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
