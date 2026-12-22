import * as C from "@sl/contracts";

export type Person = { personId: string; name: string };
/**
 * (ADR-0065) As pessoas escolhidas para um pacote, com os nomes para a tela. O beneficiário vai junto: trocar quem
 * recebe as doses desfaz a escolha, porque o representante é daquela pessoa.
 */
export type ContractChoice = {
  beneficiaryId: string;
  contractor: Person | null;
  legalRepresentative: Person | null;
  debtAssumedBy: Person | null;
};
export const emptyChoice = (beneficiaryId: string): ContractChoice => ({
  beneficiaryId,
  contractor: null,
  legalRepresentative: null,
  debtAssumedBy: null,
});
/** As escolhas gravadas no item da venda. */
export function savedChoice(item: Pick<C.SaleItem, "beneficiary" | "package">): ContractChoice | null {
  const parties = item.package?.parties;
  if (!item.beneficiary || !parties) return null;
  const { contractor, legalRepresentative, debtAssumedBy } = parties;
  return { beneficiaryId: item.beneficiary.personId, contractor, legalRepresentative, debtAssumedBy };
}
/** O que vai ao servidor: só os ids. Nulo limpa a escolha. */
export function choiceRequest(
  choice: ContractChoice | null | undefined,
  beneficiaryId: string | null | undefined,
): C.PackagePartiesInput | null {
  if (!choice || choice.beneficiaryId !== beneficiaryId) return null;
  if (!choice.contractor && !choice.legalRepresentative && !choice.debtAssumedBy) return null;
  return C.normalizePackageParties({
    contractorPersonId: choice.contractor?.personId ?? null,
    legalRepresentativePersonId: choice.legalRepresentative?.personId ?? null,
    debtAssumedByPersonId: choice.debtAssumedBy?.personId ?? null,
  });
}
export const suggested = (s: C.PartySuggestion): Person => ({ personId: s.personId, name: s.name });
export const suggestionLabel = (s: C.PartySuggestion) =>
  s.relationship ? `${s.name} (${C.GUARDIAN_RELATIONSHIP_LABELS[s.relationship].toLowerCase()})` : s.name;

/**
 * Quem contrata muda. O representante só acompanha quando era a mesma pessoa (ou ainda não havia); escolhido à parte,
 * ele fica. A dívida volta para quem contrata.
 */
export function withContractor(
  choice: ContractChoice,
  contractor: Person,
  suggestions: C.PartySuggestions,
): ContractChoice {
  const legal = suggestions.legalRepresentatives;
  const own = legal.find((l) => l.personId === contractor.personId);
  const only = legal.length === 1 ? legal[0] : undefined;
  const kept = legal.find((l) => l.personId === choice.legalRepresentative?.personId);
  const together = choice.legalRepresentative?.personId === choice.contractor?.personId;
  const followed = together ? (own ?? kept) : (kept ?? own);
  const representative = suggestions.representationRequired ? (followed ?? only) : undefined;
  return {
    ...choice,
    contractor,
    legalRepresentative: representative ? suggested(representative) : null,
    debtAssumedBy: choice.debtAssumedBy?.personId === contractor.personId ? null : choice.debtAssumedBy,
  };
}
/** O preenchimento de um clique, quando o cadastro não deixa dúvida. */
export function oneClickChoice(beneficiaryId: string, suggestions: C.PartySuggestions): ContractChoice | null {
  const ids = C.oneClickParties(suggestions);
  const who = suggestions.self ?? suggestions.legalRepresentatives[0];
  if (!ids || !who) return null;
  return {
    beneficiaryId,
    contractor: suggested(who),
    legalRepresentative: ids.legalRepresentativePersonId ? suggested(who) : null,
    debtAssumedBy: null,
  };
}
/** Falta algo nas escolhas. Não impede salvar o orçamento nem a venda: só o termo fica pendente. */
export function choiceMissing(choice: ContractChoice | null, suggestions: C.PartySuggestions) {
  if (!choice?.contractor) return "Falta escolher quem contrata";
  if (!suggestions.representationRequired) return null;
  const representative = choice.legalRepresentative;
  if (!representative) return "Falta escolher quem representa";
  return suggestions.legalRepresentatives.some((l) => l.personId === representative.personId)
    ? null
    : `O vínculo legal de ${representative.name} não vale mais. Escolha quem representa`;
}
