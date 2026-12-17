import type { SessionContext } from "@sl/contracts";

// Transporte efêmero para a tela de cadastro. Sem custos, dados pessoais ou valor na URL.
const scope = (session: SessionContext, item: string) =>
  [session.tenant.id, session.user.id, session.activeUnitId, item].join(".");
let suggestion: { key: string; price: string; until: number } | undefined;
export function suggestPrice(session: SessionContext, item: string, price: string | null) {
  suggestion = price ? { key: scope(session, item), price, until: Date.now() + 120000 } : undefined;
}
export function suggestedPrice(session: SessionContext, item: string) {
  if (suggestion && suggestion.key === scope(session, item) && Date.now() < suggestion.until) return suggestion.price;
}
