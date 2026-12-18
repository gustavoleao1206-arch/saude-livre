import * as C from "@sl/contracts";
import { resetAdminStore } from "@/mocks/admin/store";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createFiscalMock, processFiscalQueue, resetFiscalStore } from "@/mocks/fiscal/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { cid, confirmed, manager, reception, reset } from "../commerce/fixtures";
export const admin = () => getMockSession("admin");
export function setup() {
  reset();
  resetFiscalStore();
  resetAdminStore();
}
export function paidSale() {
  const sale = getCommerceStore(admin()).sales.find((s) => s.paymentStatus === "paid" && Number(s.total) > 0)!;
  if (!sale) throw new Error("Falta uma venda paga fictícia");
  return sale;
}
/** Serviço com duas unidades pagas em dinheiro. `refund` devolve uma delas e devolve a venda quitada pelo saldo. */
export async function saleOfTwo() {
  const api = createSalesMock(reception());
  const { id } = await confirmed(reception(), { items: [{ itemKind: "service", itemId: cid(500), quantity: 2 }] });
  const paid = await api.pay(id, { method: "cash", amount: (await api.get(id)).total, tendered: "1000" });
  const half = C.centsToMoney(C.moneyToCents(paid.total) / 2n);
  return {
    id,
    total: paid.total,
    half,
    refund: async () => {
      const request = await api.createRequest(id, {
        kind: "cancellation",
        version: paid.version,
        items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: half }],
        reason: "Uma unidade a menos",
      });
      await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
      await api.executeRefund((await api.get(id)).refunds[0]!.id, {});
      return api.get(id);
    },
  };
}
export const settingsInput: C.FiscalSettingsUpdateRequest = {
  version: 0,
  enabled: true,
  municipalRegistration: "12345",
  municipalityCode: "2704302",
  taxRegime: "lucro_real",
  serviceCode: "040101",
  serviceDescription: "Serviço de vacinação fictício",
  issRate: "2.00",
  cbsRate: "0.90",
  ibsRate: "0.10",
};
export async function configured(code = "040101") {
  const api = createFiscalMock(admin());
  await api.updateSettings(paidSale().legalEntityId, { ...settingsInput, serviceCode: code });
  return api;
}

// Somente bytes fictícios: nenhum certificado real é usado nos testes.
export const certificateInput = { pfxBase64: "AQIDBA==", password: "senha-de-teste" };
export const nationalInput: C.FiscalNationalSettingsUpdate = {
  environment: "homologation",
  nbsCode: "123456789",
  specialTaxRegime: "0",
  dpsSeries: "123",
  dpsNextNumber: 10,
  sendIssRate: false,
  approximateTaxes: { federal: "1.00", state: "2.00", municipal: "3.00" },
  ibsCbs: { cst: "000", classCode: "000001", operationIndicator: null },
};

export async function nationalNote() {
  const api = createFiscalMock(admin());
  await api.uploadCertificate(paidSale().legalEntityId, certificateInput);
  await api.updateSettings(paidSale().legalEntityId, { ...settingsInput, national: nationalInput });
  const d = await api.enqueue({ saleId: paidSale().id });
  processFiscalQueue(admin());
  return api.document(d.id);
}
