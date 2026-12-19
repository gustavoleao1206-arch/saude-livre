"use client";
import { useSession } from "@/lib/session/session-provider";
import { formatMoney } from "@/features/purchases/money";

/** A nota pode não informar a CBS e o IBS: isso não é zero. */
export const creditMoney = (value: string | null) => (value === null ? "Não informado" : formatMoney(value));

/**
 * Quem decide o crédito: `finance.write` numa unidade do CNPJ. Só decide o que a tela mostra; a API confere de novo.
 */
export function useCreditDecision() {
  const session = useSession();
  const network = session.networkPermissions.includes("finance.write");
  const active = session.units.find((u) => u.id === session.activeUnitId);
  const entity = session.permissions.includes("finance.write") ? active?.legalEntityId : undefined;
  return {
    canDecide: (legalEntityId: string) => network || entity === legalEntityId,
    canDecideSome: network || entity !== undefined,
  };
}
