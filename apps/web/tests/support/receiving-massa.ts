import * as C from "@sl/contracts";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import type { Note, NoteItem } from "./receipt-note";

/**
 * A nota do caso que motivou a tela nova, toda FICTÍCIA: dois itens em caixas, um com o código de barras e outro sem, e
 * nenhum dos dois com apresentação ativa no catálogo da massa. Nenhuma marca, código ou lote é real.
 */
export const ALFA_GTIN = "7890000000994";
export const alfa: NoteItem = {
  name: "MARCALFA CX 1 SERINGA 0,5ML LABX",
  unit: "CX",
  quantity: 20,
  value: "1000.00",
  code: "900001",
  gtin: ALFA_GTIN,
  lots: [{ number: "LA1", quantity: 20, expiresOn: "2031-03-31" }],
};
export const beta: NoteItem = {
  name: "MARCABETA 20 CX C/1 SER 0,5ML LABX",
  unit: "CX",
  quantity: 21,
  value: "1050.00",
  code: "900002",
  lots: [{ number: "LB1", quantity: 21, expiresOn: "2029-09-30" }],
};
export const twoItems: Note = { number: 7300, items: [alfa, beta] };

/** Uma apresentação a mais no catálogo da massa. */
export function addProduct(
  session: C.SessionContext,
  n: number,
  change: Partial<C.VaccineProduct> & Pick<C.VaccineProduct, "tradeName">,
): C.VaccineProduct {
  const store = getSuppliesStore(session);
  const product = C.VaccineProductSchema.parse({
    ...store.products[0],
    id: supplyId(n),
    manufacturer: "Laboratório X",
    anvisaRegistration: String(1000000000000 + n),
    gtin: null,
    dosesPerVial: 1,
    vialsPerPack: 1,
    volumeMl: 0.5,
    openVialHours: null,
    locked: false,
    status: "active",
    ...change,
  });
  store.products.push(product);
  return product;
}
