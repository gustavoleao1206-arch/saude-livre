import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const session = () => {
  const s = getMockSession("admin");
  return {
    ...s,
    permissions: [
      ...new Set<C.PermissionCode>([
        ...s.permissions,
        "stock.transfer",
        "stock.transfer.request",
        "stock.transfer.resolve",
      ]),
    ],
  };
};
export const unitId = session().activeUnitId!;
export const units: C.StockTransferUnitOption[] = [
  { id: unitId, name: "Serraria", code: "SER", legalEntityId: id(80), companyRoot: "11222333" },
  { id: id(2), name: "Ponta Verde", code: "PV", legalEntityId: id(80), companyRoot: "11222333" },
  { id: id(3), name: "Unidade de outro CNPJ", code: "OUT", legalEntityId: id(81), companyRoot: "44555666" },
  { id: id(4), name: "Filial da mesma empresa", code: "FIL", legalEntityId: id(82), companyRoot: "11222333" },
];
export const lot = (n = 1): C.StockLotRef => ({
  id: id(100 + n),
  lotNumber: `SINTETICO-${n}`,
  expiresOn: "2027-01-15",
  manufacturedOn: null,
  product: {
    id: id(20),
    tradeName: "Apresentação sintética",
    vaccineName: "Vacina sintética",
    manufacturer: "Fabricante sintético",
    vaccineId: id(21),
    dosesPerVial: 1,
  },
});
export const balances: C.StockBalance[] = [1, 2].map((n) => ({
  unitId,
  unitName: "Serraria",
  lot: lot(n),
  onHand: 100,
  reserved: 0,
  blocked: 0,
  available: 100,
  expired: false,
  daysToExpiry: n === 1 ? 20 : 50,
  recallActive: false,
}));
export const syringe: C.ConsumableRef = {
  id: id(40),
  name: "Seringa sintética",
  category: "application",
  unit: "unit",
};
/** O saldo dos insumos na origem. */
export const supplies: C.ConsumableStock = {
  items: [
    {
      consumable: { ...syringe, status: "active" },
      onHand: 300,
      averageCost: null,
      value: null,
      canOpen: false,
      lastMovementAt: null,
    },
  ],
  totalValue: null,
};
export const sentSyringe = (patch: Partial<C.StockTransferConsumable> = {}): C.StockTransferConsumable => ({
  id: id(301),
  consumable: syringe,
  noteItemNumber: null,
  quantitySent: 200,
  quantityReceived: null,
  resolution: null,
  ...patch,
});
export const transfer = (patch: Partial<C.StockTransfer> = {}): C.StockTransfer =>
  C.StockTransferSchema.parse({
    id: id(10),
    number: 321,
    status: "in_transit",
    fromUnit: units[0],
    toUnit: units[1],
    crossEntity: false,
    sameCompany: false,
    nfeKey: null,
    nfeDocumentId: null,
    fiscalIssues: [],
    dispatchTemperature: 4.5,
    arrivalTemperature: null,
    arrivalOutOfRange: false,
    requestNote: null,
    dispatchNote: null,
    items: [],
    lines: [1, 2].map((n) => ({
      id: id(200 + n),
      lot: lot(n),
      dosesSent: 87,
      dosesCounted: null,
      dosesReceived: null,
      expiredInTransit: false,
      resolution: null,
      shortExpiry: false,
    })),
    consumables: [],
    requested: null,
    rejected: null,
    dispatched: { at: "2026-11-29T12:00:00Z", userId: id(30), name: "Operador sintético" },
    received: null,
    resolved: null,
    cancelled: null,
    version: 1,
    can: { dispatch: false, reject: false, receive: false, cancel: false, resolve: false, adjustNote: false },
    ...patch,
  });
