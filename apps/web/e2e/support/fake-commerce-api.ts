// Rotas de EMPRESAS CLIENTES, VENDAS, CAIXA, FINANCEIRO, PACOTES (M09) e CRM modo A (M11) da API fictícia dos E2E com mocks (somente
// testes; ver fake-api.ts), seções 4.1 a 4.4 de `.ai/architecture/M05-M06-vendas-financeiro.md`.
// Mesmas rotas, métodos e status da API real. As regras e a massa vêm da API fictícia em memória
// `src/mocks/commerce/*`, a mesma dos testes de componente.
//
// Massa por MUNDO (contexto do navegador), como em suprimentos: os fluxos trocam de perfil no meio do
// teste (o Caixa pede, o Gerente aprova, o Caixa devolve). O tenant fictício do mundo é o MESMO de
// suprimentos (`tenantOf`), porque a venda lê as vacinas do catálogo fictício; as pessoas vêm da massa
// semeada do mock de pacientes (os mesmos ids em todo tenant).
//
// Como a API real:
// - `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira a unidade da
//   requisição;
// - `Idempotency-Key` é obrigatório nas rotas que o exigem (`validation_failed`); a repetição não é
//   simulada.
import {
  SalesDeskPageSchema,
  SalesDeskRequestSchema,
  SaleContextRequestSchema,
  SaleContextSchema,
  type SessionContext,
} from "@sl/contracts";
import type { AccountingData } from "../../src/features/accounting/data";
import type { CashData } from "../../src/features/cash/data";
import type { CompaniesData } from "../../src/features/companies/data";
import type { FinanceData } from "../../src/features/finance/data";
import type { FiscalData } from "../../src/features/fiscal/data";
import type { SalesData } from "../../src/features/sales/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createAccountingMock } from "../../src/mocks/accounting/data";
import { createCashMock } from "../../src/mocks/commerce/cash";
import { createCompaniesMock } from "../../src/mocks/commerce/companies";
import { createDocumentReadingMock } from "../../src/mocks/commerce/documents";
import type { BoletosData } from "../../src/features/finance/boletos-data";
import { createBoletosMock } from "../../src/mocks/commerce/boletos";
import { createFinanceMock } from "../../src/mocks/commerce/finance";
import type { DocumentReadingData } from "../../src/features/finance/document-reading-data";
import { createFiscalMock, getFiscalStore } from "../../src/mocks/fiscal/data";
import { runFiscalDistributionMock } from "../../src/mocks/fiscal/distribution";
import { createSalesMock } from "../../src/mocks/commerce/sales";
import type { OfficialRecordsData } from "../../src/features/official-records/data";
import { createOfficialRecordsMock } from "../../src/mocks/official-records/data";
import type { PackagesData } from "../../src/features/packages/data";
import type { CrmData } from "../../src/features/crm/data";
import { createCrmMock } from "../../src/mocks/crm/data";
import { mockJourney } from "../../src/mocks/packages/journey";
import { createPackagesMock } from "../../src/mocks/packages/data";
import type { PackageTermData } from "../../src/features/packages/term-data";
import { createPackageTermMock, signTermMock } from "../../src/mocks/packages/terms";
import { commerceMockControls, getCommerceStore } from "../../src/mocks/commerce/store";
import { getSuppliesStore } from "../../src/mocks/supplies/store";
import { balances, getStockState, pendingByVaccine } from "../../src/mocks/supplies/stock-state";

interface Apis {
  session: SessionContext;
  accounting: AccountingData;
  sales: SalesData;
  cash: CashData;
  finance: FinanceData;
  documents: DocumentReadingData;
  boletos: BoletosData;
  companies: CompaniesData;
  fiscal: FiscalData;
  packages: PackagesData;
  terms: PackageTermData;
  crm: CrmData;
  records: OfficialRecordsData;
}
type Query = Record<string, string>;
type Handler = (api: Apis, ids: string[], query: Query, body: never) => Promise<unknown>;

const ID = "([0-9a-fA-F-]{36})";
const route = (method: string, path: string, status: number, handler: Handler, idempotent = false) =>
  ({ method, pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`), status, handler, idempotent }) as const;
const IDEM = true;

/**
 * ADR-0050: a situação da busca no Ambiente Nacional. O primeiro CNPJ já tem o certificado A1 (fictício). A rotina da API
 * roda em segundo plano: aqui ela roda DEPOIS da resposta, e a leitura seguinte já vê o resultado.
 */
async function distribution({ session, fiscal }: Apis) {
  const db = getFiscalStore(session);
  const { legalEntityId } = db.settings[0]!;
  if (!db.certificates[legalEntityId])
    await fiscal.uploadCertificate(legalEntityId, { pfxBase64: "AQIDBA==", password: "senha-de-teste" });
  const result = await fiscal.distribution();
  runFiscalDistributionMock(session, db);
  return result;
}

// O mesmo estoque e os mesmos direitos sintéticos usados nos cenários de suprimentos e comércio.
function context(session: SessionContext, body: unknown) {
  const { unitId, personId } = SaleContextRequestSchema.parse(body);
  const allowed = (p: SessionContext["permissions"][number]) => session.permissions.includes(p);
  if (
    unitId !== session.activeUnitId ||
    !allowed("sales.write") ||
    (personId && (!allowed("patients.read") || !allowed("sales.read")))
  ) {
    throw new ProblemError(problemFromCode("access.forbidden"));
  }
  const store = getCommerceStore(session);
  const stock = getStockState(session);
  const catalog = getSuppliesStore(session);
  const lots = balances(stock, session, unitId);
  const incomplete = pendingByVaccine(stock, unitId);
  const vaccines = catalog.vaccines
    .filter((v) => v.status === "active")
    .map((v) => {
      const positions = lots.filter((l) => l.lot.product.vaccineId === v.id);
      const pending = incomplete.get(v.id)?.doses ?? 0;
      const sum = (value: (l: (typeof positions)[number]) => number) => positions.reduce((n, l) => n + value(l), 0);
      return {
        vaccineId: v.id,
        vaccineName: v.name,
        physical: sum((l) => l.onHand) + pending,
        pending,
        available: sum((l) => (l.recallActive ? 0 : l.available)),
        reserved: sum((l) => l.reserved),
        blocked: sum((l) => l.blocked),
        recalled: sum((l) => (l.recallActive ? l.onHand : 0)),
        expired: sum((l) => (l.expired ? l.onHand : 0)),
        quarantine: 0,
        promised: 0,
        ownReserved: 0,
        inTransit: 0,
        products: catalog.products
          .filter((p) => p.vaccineId === v.id)
          .map((p) => ({
            id: p.id,
            name: p.tradeName + " · " + p.manufacturer,
            gtin: p.gtin,
            available: sum((l) => (!l.recallActive && l.lot.product.id === p.id ? l.available : 0)),
          })),
      };
    });
  const drafts = store.sales
    .filter(
      (s) =>
        personId &&
        s.unitId === unitId &&
        s.status === "draft" &&
        (s.payer?.personId === personId || s.items.some((i) => i.beneficiary?.personId === personId)),
    )
    .map((s) => ({ id: s.id, updatedAt: s.created.at }));
  const entitlements = store.entitlements
    .filter(
      (e) =>
        personId &&
        e.beneficiary?.personId === personId &&
        e.soldUnitId === unitId &&
        ["pending", "scheduled", "reserved"].includes(e.status) &&
        !e.package?.expired,
    )
    .map((e) => ({ ...e, paid: store.sales.find((s) => s.id === e.saleId)?.paymentStatus === "paid" }));
  return SaleContextSchema.parse({ unitId, vaccines, entitlements, drafts, appointments: [], truncated: false });
}

// As rotas fixas (`sales/summary`, `cash/sessions/current`, …) vêm antes das com `:id`, como na API real.
// Apenas para os testes do navegador. A API real tem a cobertura PostgreSQL em test/commerce.
async function desk(api: Apis, body: unknown) {
  const q = SalesDeskRequestSchema.parse(body);
  if (q.unitId !== api.session.activeUnitId) throw new ProblemError(problemFromCode("access.forbidden"));
  const store = getCommerceStore(api.session);
  const items = (
    await api.sales.list({
      unitId: q.unitId,
      limit: 100,
      from: q.from,
      to: q.to,
      status: q.status,
      paymentStatus: q.payment,
      companyId: q.companyId,
    })
  ).items;
  const rows = items.flatMap((s) => {
    if (q.saleId && s.id !== q.saleId) return [];
    const sale = store.sales.find((x) => x.id === s.id)!;
    const doses = store.entitlements.filter((e) => e.saleId === s.id && e.status !== "cancelled");
    const pending = doses.filter((e) => e.status === "pending");
    const name = s.payerName ?? s.companyName ?? "Atendimento";
    if (
      q.text &&
      ![name, s.number?.toString(), ...doses.map((d) => d.beneficiary?.name)].some((n) =>
        n?.toLowerCase().includes(q.text!.toLowerCase()),
      )
    )
      return [];
    return [
      {
        id: s.id,
        name,
        number: s.number,
        at: s.createdAt,
        items: s.itemsLabel,
        status: s.status,
        payment: s.paymentStatus,
        billing: sale.billing,
        total: s.total,
        balance: s.openBalance,
        appointment: null,
        doses: doses.length,
        applied: doses.filter((d) => d.status === "applied").length,
        planned: pending.length,
        waiting: pending.filter((d) => d.intent === "immediate").length,
        fiscal: api.session.permissions.includes("fiscal.read")
          ? {
              id: null,
              state: "waiting",
              attention: false,
              attempts: 0,
              next: null,
              updated: null,
              deadline: null,
              kind: null,
            }
          : null,
        rnds: null,
      },
    ];
  });
  const open = rows.filter((r) => r.status === "confirmed" && r.billing === "counter" && r.balance !== "0.00"),
    room = rows.filter((r) => r.waiting);
  const day = (stamp: string) => new Date(stamp).toLocaleDateString("pt-BR", { timeZone: "America/Maceio" });
  const asOf = new Date().toISOString();
  const today = rows.filter((r) => day(r.at) === day(asOf));
  const chosen = {
    today,
    open,
    room,
    all: rows,
    late: open.filter((r) => r.payment === "unpaid" && Date.parse(r.at) < Date.now() - 86400000),
    issues: [],
  }[q.quick ?? "all"];
  return SalesDeskPageSchema.parse({
    today: today.length,
    open: open.length,
    room: room.length,
    issues: 0,
    total: chosen.length,
    asOf,
    rows: chosen.slice(q.offset ?? 0, (q.offset ?? 0) + 25),
  });
}

const ROUTES = [
  route("POST", "package-journeys/query", 200, (api, _i, _q, b) => mockJourney(api.session, b)),
  route("POST", "sales-desk/query", 200, (api, _i, _q, b) => desk(api, b)),
  // --- empresas clientes e contratos (4.1, Etapa 4b)
  route("GET", "client-companies", 200, (a, _i, q) => a.companies.companies(q)),
  route("POST", "client-companies/search", 200, (a, _i, _q, b) => a.companies.companies(b)),
  route("POST", "client-companies", 201, (a, _i, _q, b) => a.companies.createCompany(b), IDEM),
  route("GET", "client-companies/:id", 200, (a, [id]) => a.companies.company(id!)),
  route("GET", "client-companies/:id/history", 200, (a, [id]) => a.companies.companyHistory(id!)),
  route("GET", "client-companies/:id/documents", 200, (a, [id]) => a.companies.companyDocuments(id!)),
  route("PATCH", "client-companies/:id", 200, (a, [id], _q, b) => a.companies.updateCompany(id!, b)),
  route(
    "POST",
    "client-companies/:id/deactivate",
    200,
    (a, [id], _q, b) => a.companies.deactivateCompany(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "client-companies/:id/reactivate",
    200,
    (a, [id], _q, b) => a.companies.reactivateCompany(id!, b),
    IDEM,
  ),
  route("GET", "company-contracts", 200, (a, _i, q) => a.companies.contracts(q)),
  route("POST", "company-contracts", 201, (a, _i, _q, b) => a.companies.createContract(b), IDEM),
  // (ADR-0067) A tela nova de empresas e contratos.
  route("POST", "company-contracts/search", 200, (a, _i, _q, b) => a.companies.searchContracts(b)),
  route("GET", "company-contracts/summary", 200, (a, _i, q) => a.companies.summary(q.unitId)),
  route("GET", "company-contracts/responsibles", 200, (a) => a.companies.responsibles()),
  route("GET", "company-contracts/documents/:id/file", 200, (a, [id]) => a.companies.documentFile(id!)),
  route("GET", "company-contracts/:id", 200, (a, [id]) => a.companies.contract(id!)),
  route("GET", "company-contracts/:id/history", 200, (a, [id]) => a.companies.contractHistory(id!)),
  route("GET", "company-contracts/:id/documents", 200, (a, [id]) => a.companies.contractDocuments(id!)),
  route("PUT", "company-contracts/:id/responsible", 200, (a, [id], _q, b) => a.companies.setResponsible(id!, b)),
  route("POST", "company-contracts/:id/amendments/:id/approve", 200, (a, [id, amendment], _q, b) =>
    a.companies.approveAmendment(id!, amendment!, b),
  ),
  route("POST", "company-contracts/:id/amendments/:id/reject", 200, (a, [id, amendment], _q, b) =>
    a.companies.rejectAmendment(id!, amendment!, b),
  ),
  // O corpo do envio é o próprio PDF, com o nome no cabeçalho.
  route("POST", "company-contract-imports/files", 200, (a, _i, q, b) => a.companies.uploadContract(b, q as never)),
  route("GET", "company-contract-imports", 200, (a, _i, q) => a.companies.imports(q as never)),
  route("GET", "company-contract-imports/:id", 200, (a, [id]) => a.companies.contractImport(id!)),
  route("PATCH", "company-contract-imports/:id", 200, (a, [id], _q, b) => a.companies.updateImport(id!, b)),
  route("POST", "company-contract-imports/:id/reread", 200, (a, [id], _q, b) => a.companies.rereadImport(id!, b)),
  route("POST", "company-contract-imports/:id/documents/:id/remove", 200, (a, [id, doc], _q, b) =>
    a.companies.removeImportDocument(id!, doc!, b),
  ),
  route("POST", "company-contract-imports/:id/discard", 200, (a, [id], _q, b) => a.companies.discardImport(id!, b)),
  route(
    "POST",
    "company-contract-imports/:id/confirm",
    200,
    (a, [id], _q, b) => a.companies.confirmImport(id!, b),
    IDEM,
  ),
  route("PATCH", "company-contracts/:id", 200, (a, [id], _q, b) => a.companies.updateContract(id!, b)),
  route("PUT", "company-contracts/:id/withholding", 200, (a, [id], _q, b) =>
    a.companies.updateWithholding(id!, b as never),
  ),
  route("POST", "company-contracts/:id/activate", 200, (a, [id], _q, b) => a.companies.activateContract(id!, b), IDEM),
  route("POST", "company-contracts/:id/end", 200, (a, [id], _q, b) => a.companies.endContract(id!, b), IDEM),
  route("POST", "company-contracts/:id/cancel", 200, (a, [id], _q, b) => a.companies.cancelContract(id!, b), IDEM),
  // --- serviços, preços e alçadas (4.1)
  route("GET", "sale-services", 200, (a, _i, q) => a.sales.services(q)),
  route("POST", "sale-services", 201, (a, _i, _q, b) => a.sales.createService(b), IDEM),
  route("GET", "sale-services/:id", 200, (a, [id]) => a.sales.service(id!)),
  route("PATCH", "sale-services/:id", 200, (a, [id], _q, b) => a.sales.updateService(id!, b)),
  route("POST", "sale-services/:id/deactivate", 200, (a, [id], _q, b) => a.sales.deactivateService(id!, b)),
  route("POST", "sale-services/:id/reactivate", 200, (a, [id], _q, b) => a.sales.reactivateService(id!, b)),
  route("GET", "sale-prices/current", 200, (a, _i, q) => a.sales.currentPrices(q as never)),
  route("GET", "sale-prices/history", 200, (a, _i, q) => a.sales.priceHistory(q as never)),
  route("GET", "sale-prices/table", 200, (a, _i, q) => a.sales.priceTable(q as never)),
  route("POST", "sale-prices", 201, (a, _i, _q, b) => a.sales.createPrice(b), IDEM),
  // 0.23.0 (C-23).
  route("POST", "sale-prices/:id/cancel", 200, (a, [id]) => a.sales.cancelPrice(id!)),
  route("GET", "settings/sale-discount-limits", 200, (a) => a.sales.discountLimits()),
  route("PUT", "settings/sale-discount-limits", 200, (a, _i, _q, b) => a.sales.updateDiscountLimits(b)),
  // --- vendas (4.2)
  route("GET", "sales", 200, (a, _i, q) => a.sales.list(q as never)),
  route("POST", "sales/context", 200, async (a, _i, _q, b) => context(a.session, b)),
  route("POST", "sales", 201, (a, _i, _q, b) => a.sales.create(b), IDEM),
  route("GET", "sales/summary", 200, (a, _i, q) => a.sales.summary(q as never)),
  route("GET", "sales/alerts", 200, (a, _i, q) => a.sales.alerts(q as never)),
  // (ADR-0067) Os convênios da unidade, antes da rota que leria "agreements" como o id de uma venda.
  route("GET", "sales/agreements", 200, (a, _i, q) => a.sales.agreements(q as never)),
  route("GET", "sales/:id", 200, (a, [id]) => a.sales.get(id!)),
  route("PATCH", "sales/:id", 200, (a, [id], _q, b) => a.sales.update(id!, b)),
  route("POST", "sales/:id/confirm", 200, (a, [id], _q, b) => a.sales.confirm(id!, b), IDEM),
  route("POST", "sales/:id/discard", 200, (a, [id], _q, b) => a.sales.discard(id!, b), IDEM),
  route("POST", "sales/:id/cancel", 200, (a, [id], _q, b) => a.sales.cancel(id!, b), IDEM),
  route("POST", "sales/:id/payments", 201, (a, [id], _q, b) => a.sales.pay(id!, b), IDEM),
  route("POST", "sales/:id/exchanges", 200, (a, [id], _q, b) => a.sales.exchange(id!, b), IDEM),
  route("POST", "sales/:id/requests", 201, (a, [id], _q, b) => a.sales.createRequest(id!, b), IDEM),
  // M09 (T-0027): a troca de vacina da dose do pacote (P6).
  route("POST", "sales/:id/package-swap", 201, (a, [id], _q, b) => a.packages.requestSwap(id!, b), IDEM),
  route("POST", "sales/:id/receipts/:id/print", 200, (a, [id, payment]) => a.sales.printPaymentReceipt(id!, payment!)),
  route("GET", "sale-requests", 200, (a, _i, q) => a.sales.requests(q as never)),
  route("POST", "sale-requests/:id/approve", 200, (a, [id], _q, b) => a.sales.approveRequest(id!, b), IDEM),
  route("POST", "sale-requests/:id/reject", 200, (a, [id], _q, b) => a.sales.rejectRequest(id!, b), IDEM),
  route("POST", "sale-requests/:id/withdraw", 200, (a, [id]) => a.sales.withdrawRequest(id!), IDEM),
  route("GET", "dose-entitlements", 200, (a, _i, q) => a.sales.entitlements(q as never)),
  route("POST", "dose-entitlements/:id/beneficiary", 200, (a, [id], _q, b) => a.sales.changeBeneficiary(id!, b), IDEM),
  route("GET", "dose-entitlements/:id/package-swap-options", 200, (a, [id]) => a.packages.swapOptions(id!)),
  // --- pacotes de vacinação (M09, ADR-0016; T-0027): catálogo da rede com versões e o termo do pacote
  route("GET", "vaccine-packages", 200, (a, _i, q) => a.packages.list(q as never)),
  route("POST", "vaccine-packages", 201, (a, _i, _q, b) => a.packages.create(b), IDEM),
  // M09 (T-0036): o modelo completo, a ficha e os relatórios (antes de `vaccine-packages/:id`).
  route("GET", "package-reports/summary", 200, (a, _i, q) => a.packages.report(q as never)),
  route("GET", "package-reports/demand", 200, (a, _i, q) => a.packages.demand(q as never)),
  route("GET", "patients/:id/packages", 200, (a, [id], q) =>
    a.packages.statement(id!, (q as { unitId: string }).unitId),
  ),
  route("GET", "vaccine-packages/offers", 200, (a, _i, q) => a.packages.offers((q as { unitId: string }).unitId)),
  route("GET", "vaccine-packages/:id/pricing", 200, (a, [id], q) =>
    a.packages.pricing(id!, (q as { unitId: string }).unitId),
  ),
  route("POST", "vaccine-packages/:id/duplicate", 201, (a, [id], _q, b) => a.packages.duplicate(id!, b), IDEM),
  route("GET", "vaccine-packages/:id", 200, (a, [id]) => a.packages.get(id!)),
  route("PATCH", "vaccine-packages/:id", 200, (a, [id], _q, b) => a.packages.update(id!, b)),
  route("POST", "vaccine-packages/:id/versions", 200, (a, [id], _q, b) => a.packages.createVersion(id!, b)),
  route("POST", "vaccine-packages/:id/deactivate", 200, (a, [id], _q, b) => a.packages.deactivate(id!, b)),
  route("POST", "vaccine-packages/:id/reactivate", 200, (a, [id], _q, b) => a.packages.reactivate(id!, b)),
  // (ADR-0065) A contratação e o termo de cada pacote. O provedor de assinatura é simulado: nenhum convite sai.
  route("GET", "sales/:id/items/:id/term", 200, (a, [id, item]) => a.terms.view(id!, item!)),
  route("PUT", "sales/:id/items/:id/parties", 200, (a, [id, item], _q, b) => a.terms.parties(id!, item!, b)),
  route("POST", "sales/:id/items/:id/term/print", 200, (a, [id, item], _q, b) => a.terms.print(id!, item!, b)),
  route("POST", "sales/:id/items/:id/term/send", 200, (a, [id, item], _q, b) => a.terms.send(id!, item!, b), IDEM),
  route("POST", "sales/:id/items/:id/term/cancel", 200, (a, [id, item], _q, b) => a.terms.cancel(id!, item!, b)),
  route("GET", "patients/:id/package-contracts", 200, (a, [id]) => a.terms.contracts(id!)),
  route("GET", "package-term-settings", 200, (a) => a.terms.settings()),
  route("PUT", "package-term-settings/:id", 200, (a, [id], _q, b) => a.terms.saveSettings(id!, b)),
  // Só na API fictícia: a assinatura confirmada pelo provedor, que a API real recebe de fora.
  route("POST", "e2e/package-terms/:id/sign", 200, async (a, [id], _q, b) => ({
    signed: signTermMock(a.session, id!, (b as { role: "contractor" | "clinic" | "financial_guardian" }).role),
  })),
  route("GET", "package-terms", 200, (a) => a.packages.terms()),
  route("POST", "package-terms", 201, (a, _i, _q, b) => a.packages.draftTerm(b)),
  route("POST", "package-terms/:id/publish", 200, (a, [id]) => a.packages.publishTerm(id!)),
  // --- CRM modo A (M11, ADR-0017; T-0026): a lista de contatos da recepção, o registro e o histórico
  route("GET", "crm/contact-list", 200, (a, _i, q) => a.crm.contactList(q as never)),
  route("POST", "crm/contacts", 201, (a, _i, _q, b) => a.crm.registerContact(b), IDEM),
  route("POST", "crm/contacts/:id/void", 200, (a, [id], _q, b) => a.crm.voidContact(id!, b)),
  route("GET", "crm/contacts", 200, (a, _i, q) => a.crm.history(q as never)),
  route("GET", "sale-refunds", 200, (a, _i, q) => a.sales.refunds(q as never)),
  route("POST", "sale-refunds/:id/execute", 200, (a, [id], _q, b) => a.sales.executeRefund(id!, b), IDEM),
  route("POST", "sale-refunds/:id/reroute", 200, (a, [id], _q, b) => a.sales.rerouteRefund(id!, b), IDEM),
  route("POST", "sale-refunds/:id/receipt/print", 200, (a, [id]) => a.sales.printRefundReceipt(id!)),
  // --- caixa (4.3)
  route("GET", "cash/options", 200, (a, _i, q) => a.cash.options(q as never)),
  route("GET", "cash/sessions/current", 200, (a, _i, q) => a.cash.current(q as never)),
  route("POST", "cash/sessions", 201, (a, _i, _q, b) => a.cash.open(b), IDEM),
  route("GET", "cash/sessions", 200, (a, _i, q) => a.cash.sessions(q as never)),
  route("POST", "cash/sessions/:id/withdrawals", 201, (a, [id], _q, b) => a.cash.withdraw(id!, b), IDEM),
  route("POST", "cash/sessions/:id/supplies", 201, (a, [id], _q, b) => a.cash.supply(id!, b), IDEM),
  route("POST", "cash/sessions/:id/expenses", 201, (a, [id], _q, b) => a.cash.expense(id!, b), IDEM),
  route("POST", "cash/sessions/:id/submit", 200, (a, [id], _q, b) => a.cash.submit(id!, b), IDEM),
  route("GET", "cash/sessions/:id", 200, (a, [id]) => a.cash.session(id!)),
  route("GET", "cash/sessions/:id/report", 200, (a, [id]) => a.cash.report(id!)),
  route("POST", "cash/sessions/:id/opening-review", 200, (a, [id], _q, b) => a.cash.reviewOpening(id!, b), IDEM),
  route("POST", "cash/sessions/:id/confirm", 200, (a, [id], _q, b) => a.cash.confirm(id!, b), IDEM),
  route("POST", "cash/sessions/:id/recount", 200, (a, [id], _q, b) => a.cash.recount(id!, b), IDEM),
  route("POST", "cash/sessions/:id/force-close", 200, (a, [id], _q, b) => a.cash.forceClose(id!, b), IDEM),
  route("GET", "cash/transfers", 200, (a, _i, q) => a.cash.transfers(q as never)),
  route("POST", "cash/transfers/:id/receive", 200, (a, [id], _q, b) => a.cash.receiveTransfer(id!, b), IDEM),
  // --- receita extra, pedido de estorno e retirada do suprimento (0.16.0, decisões 35 e 36)
  route("POST", "cash/sessions/:id/incomes", 201, (a, [id], _q, b) => a.cash.income(id!, b), IDEM),
  route("POST", "cash/sessions/:id/reversal-requests", 201, (a, [id], _q, b) => a.cash.requestReversal(id!, b), IDEM),
  route("POST", "cash/transfers/:id/cancel", 200, (a, [id]) => a.cash.cancelSupply(id!), IDEM),
  route("GET", "cash/reversal-requests", 200, (a, _i, q) => a.cash.reversals(q as never)),
  route("GET", "cash/reversal-requests/:id", 200, (a, [id]) => a.cash.reversal(id!)),
  route("POST", "cash/reversal-requests/:id/approve", 200, (a, [id], _q, b) => a.cash.approveReversal(id!, b), IDEM),
  route("POST", "cash/reversal-requests/:id/reject", 200, (a, [id], _q, b) => a.cash.rejectReversal(id!, b), IDEM),
  route("POST", "cash/reversal-requests/:id/withdraw", 200, (a, [id]) => a.cash.withdrawReversal(id!), IDEM),
  // --- configuração do financeiro (4.4)
  route("GET", "finance/accounts", 200, (a, _i, q) => a.finance.accounts(q)),
  route("POST", "finance/accounts", 201, (a, _i, _q, b) => a.finance.createAccount(b), IDEM),
  route("GET", "finance/accounts/:id", 200, (a, [id]) => a.finance.account(id!)),
  route("PATCH", "finance/accounts/:id", 200, (a, [id], _q, b) => a.finance.updateAccount(id!, b)),
  route("POST", "finance/accounts/:id/deactivate", 200, (a, [id], _q, b) => a.finance.deactivateAccount(id!, b)),
  route("POST", "finance/accounts/:id/reactivate", 200, (a, [id], _q, b) => a.finance.reactivateAccount(id!, b)),
  route("GET", "finance/openings", 200, (a, _i, q) => a.finance.openings(q)),
  route("POST", "finance/openings", 201, (a, _i, _q, b) => a.finance.requestOpening(b), IDEM),
  route("POST", "finance/openings/:id/approve", 200, (a, [id]) => a.finance.approveOpening(id!), IDEM),
  route("POST", "finance/openings/:id/reject", 200, (a, [id], _q, b) => a.finance.rejectOpening(id!, b), IDEM),
  route("GET", "finance/unit-settings/:id", 200, (a, [id]) => a.finance.unitSettings(id!)),
  route("PUT", "finance/unit-settings/:id", 200, (a, [id], _q, b) => a.finance.updateUnitSettings(id!, b)),
  route("GET", "finance/acquirers", 200, (a) => a.finance.acquirers()),
  route("POST", "finance/acquirers", 201, (a, _i, _q, b) => a.finance.createAcquirer(b), IDEM),
  route("PATCH", "finance/acquirers/:id", 200, (a, [id], _q, b) => a.finance.updateAcquirer(id!, b)),
  route("POST", "finance/acquirers/:id/deactivate", 200, (a, [id], _q, b) => a.finance.deactivateAcquirer(id!, b)),
  route("POST", "finance/acquirers/:id/reactivate", 200, (a, [id], _q, b) => a.finance.reactivateAcquirer(id!, b)),
  route("POST", "finance/acquirers/:id/fee-rules", 201, (a, [id], _q, b) => a.finance.createFeeRule(id!, b), IDEM),
  route("GET", "finance/categories", 200, (a, _i, q) => a.finance.categories(q)),
  route("POST", "finance/categories", 201, (a, _i, _q, b) => a.finance.createCategory(b), IDEM),
  route("PATCH", "finance/categories/:id", 200, (a, [id], _q, b) => a.finance.updateCategory(id!, b)),
  route("POST", "finance/categories/:id/deactivate", 200, (a, [id], _q, b) => a.finance.deactivateCategory(id!, b)),
  route("POST", "finance/categories/:id/reactivate", 200, (a, [id], _q, b) => a.finance.reactivateCategory(id!, b)),
  // --- títulos, baixas, transferências, extrato, fluxo de caixa e alertas (4.4, Etapa 4b)
  route("GET", "finance/titles", 200, (a, _i, q) => a.finance.titles(q as never)),
  route("POST", "finance/titles", 201, (a, _i, _q, b) => a.finance.createTitle(b), IDEM),
  // o documento da conta (0.85.0): rotas fixas antes das com `:id`
  route("POST", "finance/titles/search", 200, (a, _i, _q, b) => a.finance.searchTitles(b)),
  route("GET", "finance/titles/summary", 200, (a, _i, q) => a.finance.titleSummary(q as never)),
  route("GET", "finance/movements", 200, (a, _i, q) => a.finance.cashMovements(q as never)),
  route("GET", "finance/titles/read-document/status", 200, (a) => a.documents.status()),
  route("POST", "finance/titles/document-matches", 200, async (a, _i, _q, b) => ({
    items: await a.documents.matches(b),
  })),
  route(
    "POST",
    "finance/titles/link-document",
    200,
    async (a, _i, _q, b) => ({ items: await a.documents.link(b) }),
    IDEM,
  ),
  route("GET", "finance/titles/:id/attachments", 200, async (a, [id]) => ({
    items: await a.documents.attachments(id!),
  })),
  // os boletos vinculados à nota (0.94.0, ADR-0071); o corpo do arquivo é o próprio arquivo (`BOLETO_FILE_PATH`)
  route("GET", "finance/boleto-drafts", 200, async (a, _i, q) => ({ items: await a.boletos.drafts(q.unitId ?? "") })),
  route("POST", "finance/boleto-drafts", 201, (a, _i, _q, b) => a.boletos.create(b), IDEM),
  route("GET", "finance/boleto-drafts/:id", 200, (a, [id]) => a.boletos.draft(id!)),
  route("PUT", "finance/boleto-drafts/:id", 200, (a, [id], _q, b) => a.boletos.update(id!, b)),
  route("POST", "finance/boleto-drafts/:id/files", 200, (a, [id], _q, b) => a.boletos.addFile(id!, b), IDEM),
  route("DELETE", "finance/boleto-drafts/:id/files/:id", 200, (a, [id, file], q) =>
    a.boletos.removeFile(id!, file!, Number(q.version)),
  ),
  route("GET", "finance/boleto-drafts/:id/files/:id/file", 200, (a, [id, file]) => a.boletos.file(id!, file!)),
  route(
    "POST",
    "finance/boleto-drafts/:id/discard",
    200,
    (a, [id], _q, b: { version: number }) => a.boletos.discard(id!, b.version),
    IDEM,
  ),
  route("POST", "finance/boleto-drafts/:id/confirm", 200, (a, [id], _q, b) => a.boletos.confirm(id!, b), IDEM),
  route("POST", "finance/boleto-targets", 200, async (a, _i, _q, b) => ({ items: await a.boletos.targets(b) })),
  route("GET", "finance/titles/:id/obligation", 200, (a, [id]) => a.boletos.obligation(id!)),
  route("POST", "finance/titles/:id/schedule", 200, (a, [id], _q, b) => a.boletos.schedule(id!, b), IDEM),
  route("POST", "finance/title-operations/:id/undo", 200, (a, [id], _q, b) => a.boletos.undo(id!, b), IDEM),
  route("POST", "finance/boletos/:id/removal", 200, (a, [id], _q, b) => a.boletos.removeBoleto(id!, b), IDEM),
  route("POST", "finance/boletos/:id/replacement", 200, (a, [id], _q, b) => a.boletos.replaceBoleto(id!, b), IDEM),
  // receita recebida e despesa já paga (0.16.1): rotas fixas antes das com `:id`
  route("POST", "finance/titles/received", 201, (a, _i, _q, b) => a.finance.createReceivedTitle(b), IDEM),
  route("POST", "finance/titles/paid", 201, (a, _i, _q, b) => a.finance.createPaidTitle(b), IDEM),
  route("POST", "finance/titles/:id/post-review", 200, (a, [id], _q, b) => a.finance.postReviewTitle(id!, b), IDEM),
  route("GET", "finance/titles/:id", 200, (a, [id]) => a.finance.title(id!)),
  route("PATCH", "finance/titles/:id", 200, (a, [id], _q, b) => a.finance.updateTitle(id!, b)),
  route("POST", "finance/titles/:id/review", 200, (a, [id], _q, b) => a.finance.reviewTitle(id!, b), IDEM),
  route("POST", "finance/titles/:id/approve", 200, (a, [id], _q, b) => a.finance.approveTitle(id!, b), IDEM),
  route("POST", "finance/titles/:id/cancel", 200, (a, [id], _q, b) => a.finance.cancelTitle(id!, b), IDEM),
  route(
    "POST",
    "finance/titles/:id/not-received",
    200,
    (a, [id], _q, b) => a.finance.markTitleNotReceived(id!, b),
    IDEM,
  ),
  route("POST", "finance/titles/:id/payment-key", 200, (a, [id]) => a.finance.revealPaymentKey(id!)),
  route("POST", "finance/titles/:id/write-off", 200, (a, [id], _q, b) => a.finance.writeOffTitle(id!, b), IDEM),
  route(
    "POST",
    "finance/titles/:id/charges-authorization",
    200,
    (a, [id], _q, b) => a.finance.authorizeTitleCharges(id!, b),
    IDEM,
  ),
  route("POST", "finance/settlement-batches", 201, (a, _i, _q, b) => a.finance.createSettlement(b), IDEM),
  route("GET", "finance/settlement-batches/:id", 200, (a, [id]) => a.finance.settlement(id!)),
  route("POST", "finance/settlements/:id/reversal", 200, (a, [id], _q, b) => a.finance.reverseSettlement(id!, b), IDEM),
  // --- despesa fixa mensal (0.16.1, decisão 37)
  route("GET", "finance/recurring-payables", 200, (a, _i, q) => a.finance.recurringPayables(q as never)),
  route("POST", "finance/recurring-payables", 201, (a, _i, _q, b) => a.finance.createRecurringPayable(b), IDEM),
  route("GET", "finance/recurring-payables/:id", 200, (a, [id]) => a.finance.recurringPayable(id!)),
  route("PATCH", "finance/recurring-payables/:id", 200, (a, [id], _q, b) => a.finance.updateRecurringPayable(id!, b)),
  route(
    "POST",
    "finance/recurring-payables/:id/submit",
    200,
    (a, [id], _q, b) => a.finance.submitRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/approve",
    200,
    (a, [id], _q, b) => a.finance.approveRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/reject",
    200,
    (a, [id], _q, b) => a.finance.rejectRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/end",
    200,
    (a, [id], _q, b) => a.finance.endRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/cancel",
    200,
    (a, [id], _q, b) => a.finance.cancelRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/pause",
    200,
    (a, [id], _q, b) => a.finance.pauseRecurringPayable(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "finance/recurring-payables/:id/resume",
    200,
    (a, [id], _q, b) => a.finance.resumeRecurringPayable(id!, b),
    IDEM,
  ),
  route("GET", "finance/transfers", 200, (a, _i, q) => a.finance.transfers(q as never)),
  route("POST", "finance/transfers", 201, (a, _i, _q, b) => a.finance.createTransfer(b), IDEM),
  route("POST", "finance/transfers/:id/confirm", 200, (a, [id], _q, b) => a.finance.confirmDeposit(id!, b), IDEM),
  route("POST", "finance/transfers/:id/reversal", 200, (a, [id], _q, b) => a.finance.reverseTransfer(id!, b), IDEM),
  route("GET", "finance/accounts/:id/movements", 200, (a, [id], q) => a.finance.statement(id!, q as never)),
  route("GET", "finance/cash-flow", 200, (a, _i, q) => a.finance.cashFlow(q as never)),
  // 0.74.0 (ADR-0055): o adiantamento de clientes
  route("GET", "finance/customer-advances", 200, (a, _i, q) => a.finance.customerAdvances(q as never)),
  route("GET", "finance/customer-advances/sales", 200, (a, _i, q) => a.finance.customerAdvanceSales(q as never)),
  route("POST", "finance/customer-advances/customers/search", 200, (a, _i, _q, b) => a.finance.advanceCustomers(b)),
  route("GET", "finance/customer-advances/customers/person/:id", 200, (a, [id], q) =>
    a.finance.advanceStatement({ kind: "person", id: id! }, q),
  ),
  route("GET", "finance/customer-advances/customers/company/:id", 200, (a, [id], q) =>
    a.finance.advanceStatement({ kind: "company", id: id! }, q),
  ),
  route("POST", "finance/customer-advances/offsets", 201, (a, _i, _q, b) => a.finance.offsetCredit(b), IDEM),
  route("GET", "finance/alerts", 200, (a, _i, q) => a.finance.alerts(q)),
  // Conciliação bancária e de cartões (0.78.0, ADR-0059). O corpo do extrato é o próprio arquivo (`RAW_BODY_PATHS` em fake-api.ts).
  route("GET", "finance/bank-reconciliation/accounts", 200, (a) => a.finance.bankAccounts()),
  route("GET", "finance/bank-reconciliation/statements", 200, (a, _i, q) => a.finance.bankStatements(q as never)),
  route(
    "POST",
    "finance/bank-reconciliation/statements",
    201,
    (a, _i, q, b: { bytes: Uint8Array<ArrayBuffer>; type: string }) =>
      a.finance.uploadBankStatement(q.accountId ?? "", new File([b.bytes], "extrato.ofx", { type: b.type })),
  ),
  route("GET", "finance/bank-reconciliation/lines", 200, (a, _i, q) => a.finance.bankLines(q as never)),
  route("GET", "finance/bank-reconciliation/lines/:id/options", 200, (a, [id]) => a.finance.bankLineOptions(id!)),
  route("GET", "finance/bank-reconciliation/movements", 200, (a, _i, q) => a.finance.bankMovements(q as never)),
  route("GET", "finance/bank-reconciliation/suggestions", 200, (a, _i, q) =>
    a.finance.bankSuggestions(q.accountId ?? ""),
  ),
  route("POST", "finance/bank-reconciliation/reconciliations", 201, (a, _i, _q, b) => a.finance.reconcileBank(b), IDEM),
  route("GET", "finance/bank-reconciliation/reconciliations/:id", 200, (a, [id]) => a.finance.bankReconciliation(id!)),
  route(
    "POST",
    "finance/bank-reconciliation/reconciliations/:id/undo",
    200,
    (a, [id], _q, b) => a.finance.undoBankReconciliation(id!, b),
    IDEM,
  ),
  route("GET", "finance/card-receivables", 200, (a, _i, q) => a.finance.cardReceivables(q as never)),
  route("GET", "finance/missing-documents", 200, (a, _i, q) => a.finance.missingDocuments(q as never)),
  // --- fiscal (M13, ADR-0015): o mock da T-0024, com as regras da API
  route("GET", "fiscal/settings", 200, (a) => a.fiscal.settings()),
  route("PUT", "fiscal/settings/:id", 200, (a, [id], _q, b) => a.fiscal.updateSettings(id!, b)),
  route("GET", "fiscal/documents", 200, (a, _i, q) => a.fiscal.documents(q as never)),
  route("POST", "fiscal/documents", 201, (a, _i, _q, b) => a.fiscal.enqueue(b), IDEM),
  route("GET", "fiscal/documents/:id", 200, (a, [id]) => a.fiscal.document(id!)),
  // 0.74.0 (ADR-0055): as notas de uma venda (a nota do pacote por dose) e a antecipação de CBS e IBS
  route("GET", "fiscal/sales/:id/notes", 200, (a, [id]) => a.fiscal.saleNotes(id!)),
  // --- apuração de CBS e IBS e retenções na fonte (0.76.0, ADR-0057)
  route("GET", "fiscal/assessments", 200, (a, _i, q) => a.fiscal.assessment(q as never)),
  route("GET", "fiscal/assessments/split", 200, (a, _i, q) => a.fiscal.assessmentSplit(q as never)),
  route("POST", "fiscal/assessments/closings", 200, (a, _i, _q, b) => a.fiscal.closeAssessment(b as never), IDEM),
  route(
    "POST",
    "fiscal/assessments/closings/:id/reopen",
    200,
    (a, [id], _q, b) => a.fiscal.reopenAssessment(id!, b as never),
    IDEM,
  ),
  route("POST", "fiscal/assessments/adjustments", 200, (a, _i, _q, b) => a.fiscal.adjustAssessment(b as never), IDEM),
  route(
    "POST",
    "fiscal/assessments/adjustments/:id/revoke",
    200,
    (a, [id], _q, b) => a.fiscal.revokeAssessmentAdjustment(id!, b as never),
    IDEM,
  ),
  route("PUT", "fiscal/assessments/official", 200, (a, _i, _q, b) => a.fiscal.informOfficialAssessment(b as never)),
  route("GET", "fiscal/withholdings", 200, (a, _i, q) => a.fiscal.withholdings(q as never)),
  route("GET", "fiscal/advance-taxes", 200, (a, _i, q) => a.fiscal.advanceTaxes(q as never)),
  route("GET", "fiscal/advance-taxes/sales", 200, (a, _i, q) => a.fiscal.advanceTaxSales(q as never)),
  route("POST", "fiscal/documents/:id/retry", 200, (a, [id]) => a.fiscal.retry(id!), IDEM),
  route("POST", "fiscal/documents/:id/cancel", 200, (a, [id], _q, b) => a.fiscal.cancel(id!, b), IDEM),
  // 0.60.0 (ADR-0049): descrição automática, numeração da DPS, IBS/CBS por vigência, prévia, retrato e diagnóstico
  route("GET", "fiscal/settings/:id/certificate", 200, (a, [id]) => a.fiscal.certificate(id!)),
  route("POST", "fiscal/settings/:id/certificate", 201, (a, [id], _q, b) => a.fiscal.uploadCertificate(id!, b), IDEM),
  route("GET", "fiscal/settings/:id/description", 200, (a, [id]) => a.fiscal.descriptionConfig(id!)),
  route("PUT", "fiscal/settings/:id/description", 200, (a, [id], _q, b) =>
    a.fiscal.updateDescriptionConfig(id!, b as never),
  ),
  route("GET", "fiscal/settings/:id/dps", 200, (a, [id]) => a.fiscal.dpsState(id!)),
  route("GET", "fiscal/tax-rules", 200, (a) => a.fiscal.taxRules()),
  route("POST", "fiscal/tax-rates", 201, (a, _i, _q, b) => a.fiscal.createTaxRate(b as never), IDEM),
  route("POST", "fiscal/tax-rates/:id/revoke", 200, (a, [id], _q, b) => a.fiscal.revokeTaxRate(id!, b as never), IDEM),
  route(
    "POST",
    "fiscal/tax-classifications",
    201,
    (a, _i, _q, b) => a.fiscal.createTaxClassification(b as never),
    IDEM,
  ),
  route(
    "POST",
    "fiscal/tax-classifications/:id/revoke",
    200,
    (a, [id], _q, b) => a.fiscal.revokeTaxClassification(id!, b as never),
    IDEM,
  ),
  route("POST", "fiscal/previews", 200, (a, _i, _q, b) => a.fiscal.preview(b as never)),
  route("GET", "fiscal/documents/:id/content", 200, (a, [id]) => a.fiscal.documentContent(id!)),
  route("GET", "fiscal/diagnostics", 200, (a) => a.fiscal.diagnostics()),
  // ADR-0050: as notas emitidas e recebidas no Ambiente Nacional
  route("GET", "fiscal/distribution", 200, distribution),
  route("PUT", "fiscal/distribution/:id", 200, (a, [id], _q, b) => a.fiscal.updateDistribution(id!, b as never)),
  route("POST", "fiscal/distribution/:id/run", 202, (a, [id]) => a.fiscal.requestDistribution(id!)),
  route("GET", "fiscal/distribution/notes", 200, (a, _i, q) => a.fiscal.distributionNotes(q as never)),
  route("GET", "fiscal/distribution/summary", 200, (a, _i, q) => a.fiscal.distributionSummary(q as never)),
  route("GET", "fiscal/distribution/notes/:id", 200, (a, [id]) => a.fiscal.distributionNote(id!)),
  route(
    "POST",
    "fiscal/distribution/notes/:id/payable",
    201,
    (a, [id]) => a.fiscal.createDistributionPayable(id!),
    IDEM,
  ),
  // ADR-0054 §14 (0.73.0): os créditos de CBS e IBS
  route("GET", "fiscal/credits", 200, (a, _i, q) => a.fiscal.credits(q as never)),
  route("GET", "fiscal/credits/summary", 200, (a, _i, q) => a.fiscal.creditSummary(q as never)),
  route("GET", "fiscal/credits/losses", 200, (a, _i, q) => a.fiscal.creditLosses(q as never)),
  route("POST", "fiscal/credits/confirm", 200, (a, _i, _q, b) => a.fiscal.confirmCredits(b as never), IDEM),
  route("GET", "fiscal/credits/:id", 200, (a, [id]) => a.fiscal.credit(id!)),
  route("POST", "fiscal/credits/:id/confirm", 200, (a, [id], _q, b) => a.fiscal.confirmCredit(id!, b as never), IDEM),
  route("POST", "fiscal/credits/:id/refuse", 200, (a, [id], _q, b) => a.fiscal.refuseCredit(id!, b as never), IDEM),
  route("POST", "fiscal/credits/:id/reverse", 200, (a, [id], _q, b) => a.fiscal.reverseCredit(id!, b as never), IDEM),
  route(
    "POST",
    "fiscal/credits/losses/(stock|transfer)/:id/review",
    200,
    (a, [source, id], _q, b) => a.fiscal.reviewCreditLoss(source as never, id!, b as never),
    IDEM,
  ),
  // --- contábil (0.75.0, ADR-0056); o arquivo do diário fica no E2E contra a API real.
  route("GET", "accounting/context", 200, (a) => a.accounting.context()),
  route("PUT", "accounting/settings", 200, (a, _i, _q, b) => a.accounting.updateSettings(b)),
  route("GET", "accounting/accounts", 200, (a) => a.accounting.accounts()),
  route("POST", "accounting/accounts", 201, (a, _i, _q, b) => a.accounting.createAccount(b)),
  route("PATCH", "accounting/accounts/:id", 200, (a, [id], _q, b) => a.accounting.updateAccount(id!, b)),
  route("GET", "accounting/cost-centers", 200, (a) => a.accounting.costCenters()),
  route("POST", "accounting/cost-centers", 201, (a, _i, _q, b) => a.accounting.createCostCenter(b)),
  route("PATCH", "accounting/cost-centers/:id", 200, (a, [id], _q, b) => a.accounting.updateCostCenter(id!, b)),
  route("GET", "accounting/mappings", 200, (a) => a.accounting.mappings()),
  route("PUT", "accounting/mappings", 200, (a, _i, _q, b) => a.accounting.updateMappings(b)),
  route("GET", "accounting/income-statement", 200, (a, _i, q) => a.accounting.statement(q as never)),
  route("GET", "accounting/entries", 200, (a, _i, q) => a.accounting.entries(q as never)),
  route("GET", "accounting/trial-balance", 200, (a, _i, q) => a.accounting.trialBalance(q as never)),
  route("GET", "accounting/closings", 200, (a) => a.accounting.closings()),
  route("POST", "accounting/closings", 200, (a, _i, _q, b) => a.accounting.close(b), IDEM),
  route("POST", "accounting/closings/:id/reopen", 200, (a, [id], _q, b) => a.accounting.reopen(id!, b), IDEM),
  route("POST", "accounting/document-waivers", 200, (a, _i, _q, b) => a.accounting.waiveDocument(b), IDEM),
  route("POST", "accounting/document-waivers/:id/revoke", 200, (a, [id]) => a.accounting.revokeWaiver(id!), IDEM),
  route("GET", "accounting/losses", 200, (a, _i, q) => a.accounting.losses(q as never)),
  route(
    "POST",
    "accounting/losses/disposals/:id/review",
    200,
    (a, [id], _q, b) => a.accounting.reviewDisposal(id!, b),
    IDEM,
  ),
  // 0.77.0 (ADR-0058): o imobilizado. O mapa em arquivo fica nos testes de tela e da API.
  route("GET", "accounting/fixed-assets", 200, (a, _i, q) => a.accounting.fixedAssets(q as never)),
  route("GET", "accounting/fixed-assets/options", 200, (a) => a.accounting.fixedAssetOptions()),
  route("GET", "accounting/fixed-assets/:id", 200, (a, [id]) => a.accounting.fixedAsset(id!)),
  route("POST", "accounting/fixed-assets", 201, (a, _i, _q, b) => a.accounting.createFixedAsset(b), IDEM),
  route("PATCH", "accounting/fixed-assets/:id", 200, (a, [id], _q, b) => a.accounting.updateFixedAsset(id!, b)),
  route(
    "POST",
    "accounting/fixed-assets/:id/moves",
    200,
    (a, [id], _q, b) => a.accounting.moveFixedAsset(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "accounting/fixed-assets/:id/disposal",
    200,
    (a, [id], _q, b) => a.accounting.disposeFixedAsset(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "accounting/fixed-assets/:id/disposal/undo",
    200,
    (a, [id], _q, b) => a.accounting.undoFixedAssetDisposal(id!, b),
    IDEM,
  ),
  route(
    "POST",
    "accounting/fixed-assets/:id/cancel",
    200,
    (a, [id], _q, b) => a.accounting.cancelFixedAsset(id!, b),
    IDEM,
  ),
  // ADR-0052: a tela Exportação contábil abre pelo menu; o arquivo fica no E2E contra a API real.
  route("GET", "fiscal/accounting-export/options", 200, (a) => a.fiscal.accountingExportOptions()),
  // 0.80.0 (ADR-0049 §4.11): a nota de teste na Produção Restrita.
  route("POST", "fiscal/settings/:id/national-test", 200, (a, [id]) => a.fiscal.sendNationalTest(id!), IDEM),
  // 0.63.0 (ADR-0049 etapa 2): a tabela do IBPT. O CSV chega como arquivo (`fake-api.ts`).
  route("GET", "fiscal/settings/:id/ibpt", 200, (a, [id]) => a.fiscal.ibpt(id!)),
  route("PUT", "fiscal/settings/:id/ibpt", 200, (a, [id], _q, b) => a.fiscal.updateIbpt(id!, b as never)),
  route("POST", "fiscal/settings/:id/ibpt/sync", 200, (a, [id], _q, b) =>
    a.fiscal.syncIbpt(id!, (b as { mode: "test" | "sync" }).mode),
  ),
  route("POST", "fiscal/settings/:id/ibpt/import", 200, (a, [id], _q, b) => a.fiscal.importIbptTable(id!, b as never)),
  route(
    "POST",
    "fiscal/settings/:id/ibpt/rates",
    201,
    (a, [id], _q, b) => a.fiscal.saveIbptRate(id!, b as never),
    IDEM,
  ),
  route(
    "POST",
    "fiscal/settings/:id/ibpt/restore",
    200,
    (a, [id], _q, b) => a.fiscal.restoreIbpt(id!, b as never),
    IDEM,
  ),
  // 0.88.0 (ADR-0066): a tela nova do Envio ao DATASUS. A anterior fica no E2E contra a API real.
  route("POST", "official-records/overview", 200, (a, _i, _q, b) => a.records.overview(b)),
  route("POST", "official-records/applications/search", 200, (a, _i, _q, b) => a.records.search(b)),
  route("GET", "official-records/applications/:id", 200, (a, [id]) => a.records.detail(id!)),
  route(
    "POST",
    "official-records/applications/:id/resume",
    200,
    (a, [id], _q, b) => a.records.resume(id!, (b as { mode: "retry" | "check" }).mode),
    IDEM,
  ),
  route("POST", "official-records/applications/:id/decision", 200, (a, [id], _q, b) => a.records.decide(id!, b), IDEM),
  route("POST", "official-records/resume", 200, (a, _i, _q, b) => a.records.resumeBatch(b), IDEM),
  route("POST", "official-records/external", 200, (a, _i, _q, b) => a.records.markExternal(b), IDEM),
  route("GET", "official-records/settings", 200, (a) => a.records.settings()),
  route("PUT", "official-records/settings/:id", 200, (a, [id], _q, b) => a.records.saveSettings(id!, b), IDEM),
  route("POST", "official-records/settings/:id/test", 200, (a, [id]) => a.records.testConnection(id!), IDEM),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface CommerceRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  unitHeader: string | null;
  idempotencyKey: string | null;
}

/** `tenantOf(mundo)`: o tenant fictício do mundo, o mesmo da API fictícia de suprimentos. */
export function createFakeCommerceApi(tenantOf: (world: string) => string) {
  // Sem espera artificial: a latência do mock é para a navegação no navegador, não para os E2E.
  commerceMockControls.latencyMs = 0;

  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(
    world: string,
    session: SessionContext,
    request: CommerceRequest,
  ): Promise<{ status: number; body: unknown } | null> {
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
    if (request.unitHeader !== null) {
      const unit = request.unitHeader.toLowerCase();
      if (!session.units.some((u) => u.id === unit)) throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      session = { ...session, activeUnitId: unit };
    }
    if (found.r.idempotent && (request.idempotencyKey === null || !IDEMPOTENCY_KEY.test(request.idempotencyKey))) {
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: [{ path: "Idempotency-Key", message: "Envie o cabeçalho Idempotency-Key" }],
        }),
      );
    }
    const scoped: SessionContext = { ...session, tenant: { ...session.tenant, id: tenantOf(world) } };
    const apis: Apis = {
      session: scoped,
      sales: createSalesMock(scoped),
      cash: createCashMock(scoped),
      finance: createFinanceMock(scoped),
      documents: createDocumentReadingMock(scoped),
      boletos: createBoletosMock(scoped),
      companies: createCompaniesMock(scoped),
      accounting: createAccountingMock(scoped),
      fiscal: createFiscalMock(scoped),
      packages: createPackagesMock(scoped),
      terms: createPackageTermMock(scoped),
      crm: createCrmMock(scoped),
      records: createOfficialRecordsMock(scoped),
    };
    const ids = found.match!.slice(1).filter((v): v is string => v !== undefined);
    const query = Object.fromEntries(request.search);
    const result = await found.r.handler(apis, ids, query, request.body as never);
    return { status: found.r.status, body: result };
  }

  return { matches, handle };
}
