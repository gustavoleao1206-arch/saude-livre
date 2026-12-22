import * as C from "@sl/contracts";

const id = (n: number) => `56000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const intercompanyEntities = [
  C.IntercompanyEntitySchema.parse({
    legalEntityId: "30000000-0000-4000-8000-000000000001",
    name: "Saúde Livre Alagoas · CNPJ demo 01",
    cnpj: "11222333000181",
  }),
  C.IntercompanyEntitySchema.parse({
    legalEntityId: "30000000-0000-4000-8000-000000000002",
    name: "Saúde Livre Nordeste · CNPJ demo 02",
    cnpj: "12ABC34501DE35",
  }),
];
const creditor = { ...intercompanyEntities[0], unit: { id: id(10), name: "Serraria · demonstração" } };
const debtor = { ...intercompanyEntities[1], unit: { id: id(11), name: "Salvador · demonstração" } };
const lot = C.StockLotRefSchema.parse({
  id: id(20),
  lotNumber: "DEMO-2026-01",
  expiresOn: "2027-12-31",
  manufacturedOn: null,
  product: {
    id: id(21),
    vaccineId: id(22),
    tradeName: "Apresentação de demonstração",
    vaccineName: "Vacina de demonstração",
    manufacturer: "Fabricante de demonstração",
    dosesPerVial: 1,
  },
});
export const intercompanySettings = C.IntercompanySettingsSchema.parse({
  crossEntityEnabled: false,
  feePerDose: "5.00",
  version: 1,
  updated: null,
});
export const intercompanyEntries = C.IntercompanyEntryPageSchema.parse({
  items: [
    {
      id: id(31),
      kind: "dose",
      reversal: true,
      reversesEntryId: id(30),
      competence: "2026-11",
      occurredAt: "2026-11-28T13:00:00Z",
      creditor,
      debtor,
      lot,
      vaccineName: "Vacina de demonstração",
      doses: -1,
      unitCost: "50.0000",
      feePerDose: "5.00",
      amount: "-55.00",
      transferNumber: null,
      closing: null,
    },
    {
      id: id(32),
      kind: "transfer",
      reversal: false,
      reversesEntryId: null,
      competence: "2026-11",
      occurredAt: "2026-11-20T13:00:00Z",
      creditor,
      debtor,
      lot,
      vaccineName: "Vacina de demonstração",
      doses: 3,
      unitCost: "50.0000",
      feePerDose: "0.00",
      amount: "150.00",
      transferNumber: 42,
      closing: null,
    },
    {
      id: id(30),
      kind: "dose",
      reversal: false,
      reversesEntryId: null,
      competence: "2026-11",
      occurredAt: "2026-11-15T13:00:00Z",
      creditor,
      debtor,
      lot,
      vaccineName: "Vacina de demonstração",
      doses: 1,
      unitCost: "50.0000",
      feePerDose: "5.00",
      amount: "55.00",
      transferNumber: null,
      closing: null,
    },
  ],
  nextCursor: null,
});
export const intercompanyBalance = C.IntercompanyBalanceSchema.parse({
  competence: "2026-11",
  monthEnded: true,
  closing: null,
  entries: 3,
  closable: true,
  pairs: [
    {
      creditor: intercompanyEntities[0],
      debtor: intercompanyEntities[1],
      creditAmount: "150.00",
      debitAmount: "0.00",
      netAmount: "150.00",
      entries: 3,
    },
  ],
});
// The contract requires the audit name field. Fixtures leave it empty; the UI uses only the account identifier.
export const intercompanyClosing = C.IntercompanyClosingSchema.parse({
  id: id(40),
  number: 12,
  competence: "2026-11",
  status: "closed",
  dueOn: "2026-12-15",
  note: null,
  entries: 3,
  pairs: intercompanyBalance.pairs.map((pair) => ({
    ...pair,
    creditorUnit: creditor.unit,
    debtorUnit: debtor.unit,
    receivableTitleId: id(50),
    payableTitleId: id(51),
    receivable: { titleId: id(50), status: "open", openAmount: pair.netAmount, blocked: false },
    payable: { titleId: id(51), status: "approved", openAmount: pair.netAmount, blocked: false },
  })),
  closed: { at: "2026-12-01T13:00:00Z", userId: id(60), name: "" },
  reversed: null,
  version: 1,
  can: { reverse: true },
});
export const intercompanyReversedClosing = C.IntercompanyClosingSchema.parse({
  ...intercompanyClosing,
  id: id(41),
  number: 11,
  competence: "2026-10",
  status: "reversed",
  version: 2,
  can: { reverse: false },
  reversed: { at: "2026-11-02T13:00:00Z", userId: id(61), name: "", reason: "Revisão dos valores de demonstração" },
});
export const intercompanyClosings = C.IntercompanyClosingPageSchema.parse({
  items: [intercompanyClosing, intercompanyReversedClosing],
  nextCursor: null,
});
/** ADR-0064: quem deve a quem. Um acerto fechado de R$ 150,00 e o que já correu no mês, ainda por fechar. */
export const intercompanyPosition = C.IntercompanyPositionSchema.parse({
  asOf: "2026-12-10T13:00:00Z",
  pairs: [
    {
      debtor: intercompanyEntities[1],
      creditor: intercompanyEntities[0],
      total: "260.00",
      toClose: {
        amount: "110.00",
        dose: { entries: 2, doses: 2, amount: "110.00" },
        transfer: { entries: 0, doses: 0, amount: "0.00" },
        since: "2026-12",
      },
      closings: [
        {
          id: intercompanyClosing.id,
          number: intercompanyClosing.number,
          competence: intercompanyClosing.competence,
          dueOn: intercompanyClosing.dueOn,
          netAmount: "150.00",
          open: "150.00",
          unmatched: null,
          debtorUnit: debtor.unit,
          creditorUnit: creditor.unit,
        },
      ],
    },
  ],
});
/** O acerto de um fechamento da massa: baixa os dois lados juntos e devolve o fechamento e a posição de depois. */
export function settledIntercompany(
  closing: C.IntercompanyClosing,
  position: C.IntercompanyPosition,
  amount: string,
): { closing: C.IntercompanyClosing; position: C.IntercompanyPosition } {
  const less = (value: string) => C.centsToMoney(C.moneyToCents(value) - C.moneyToCents(amount));
  const side = (value: C.IntercompanyClosingPair["payable"]) =>
    value && {
      ...value,
      openAmount: less(value.openAmount),
      status: C.moneyToCents(less(value.openAmount)) === 0n ? ("settled" as const) : ("partially_settled" as const),
    };
  return {
    closing: C.IntercompanyClosingSchema.parse({
      ...closing,
      pairs: closing.pairs.map((pair) => ({ ...pair, payable: side(pair.payable), receivable: side(pair.receivable) })),
      can: { reverse: false },
    }),
    position: C.IntercompanyPositionSchema.parse({
      ...position,
      pairs: position.pairs.map((pair) => ({
        ...pair,
        total: less(pair.total),
        closings: pair.closings
          .map((c) => (c.id === closing.id ? { ...c, open: less(c.open) } : c))
          .filter((c) => C.moneyToCents(c.open) !== 0n),
      })),
    }),
  };
}
