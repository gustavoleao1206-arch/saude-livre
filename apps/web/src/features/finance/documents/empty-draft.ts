import type * as C from "@sl/contracts";

/** O rascunho vazio, para a leitura do XML e para o "preencher à mão". */
export function emptyFinanceDraft(reading: C.DocumentReadingInfo): C.FinanceTitleDocumentDraft {
  return {
    reading,
    filled: [],
    supplier: null,
    documentNumber: null,
    description: null,
    dueOn: null,
    amount: null,
    paymentCode: null,
    categoryId: null,
    installments: null,
    recurringMatch: null,
    supplierSuggestions: [],
    series: null,
    issuedOn: null,
    documentTotal: null,
    parcels: [],
    uncertain: [],
    conflicts: [],
    payer: null,
    pages: { total: 0, read: 0 },
    method: "none",
  };
}
