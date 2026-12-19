import type * as C from "@sl/contracts";

/** Uma nota guardada na API fictícia, com o arquivo como chegou. */
export interface NfeMockNote {
  readonly note: C.NfeDocumentDetail;
  readonly xml: string;
  /** A unidade que guardou a nota: é dela a conta a pagar. */
  readonly unitId: string;
  /** Controle de teste: a transferência que usou a nota e se ela ainda viaja (o estoque fictício não as faz). */
  transfer?: { readonly id: string; readonly unitName: string; readonly blind: boolean };
}
export interface NfeMockStore {
  notes: NfeMockNote[];
  /** Controle de teste: transferências com a nota a ajustar. */
  transferIssues: C.NfeDocumentPending["transferIssues"];
}
const stores = new Map<string, NfeMockStore>();

export function getNfeStore(session: C.SessionContext): NfeMockStore {
  let store = stores.get(session.tenant.id);
  if (!store) {
    store = { notes: [], transferIssues: [] };
    stores.set(session.tenant.id, store);
  }
  return store;
}
export function resetNfeStore() {
  stores.clear();
}
