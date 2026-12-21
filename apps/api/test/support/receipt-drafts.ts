import type { StockReceiptDraftForm } from '@sl/contracts';

const custos = { product: '', discount: '', freight: '', insurance: '', other: '', ipi: '', icmsSt: '' };

/** (ADR-0061) Uma linha de vacina pela metade, como fica depois de importar a nota. */
export const itemDaConferencia = (dados: Partial<StockReceiptDraftForm['items'][number]> = {}) => ({
  sourceNumber: null,
  invoiceItemNumber: null,
  supplierCode: null,
  gtin: null,
  ncm: null,
  cfop: null,
  productId: null,
  orderItemId: null,
  commercialUnit: '' as const,
  quantity: null,
  isBonus: false,
  costs: custos,
  confirmShortExpiry: false,
  lots: [],
  ...dados,
});

/** (ADR-0061) O formulário da conferência de uma nota sintética. */
export const formularioDaConferencia = (
  invoice: Partial<StockReceiptDraftForm['invoice']> = {},
  dados: Partial<Omit<StockReceiptDraftForm, 'invoice'>> = {},
): StockReceiptDraftForm => ({
  supplierId: null,
  matchedWith: null,
  invoice: {
    accessKey: '',
    number: null,
    series: null,
    issuedOn: '',
    issuerCnpj: '',
    recipientCnpj: '',
    total: '',
    ...invoice,
  },
  arrivalTemperatureC: null,
  storageEquipmentId: null,
  withoutOrderReason: '',
  branchReason: '',
  items: [itemDaConferencia()],
  consumables: [],
  refusals: [],
  installments: [],
  ...dados,
});
