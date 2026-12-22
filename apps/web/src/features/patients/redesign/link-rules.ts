import * as C from "@sl/contracts";

/** A idade do paciente para a regra do vínculo. Sem nascimento, nada é presumido. */
export type DependentAge = "minor" | "adult" | "unknown";
export type LinkPerson = {
  name: string;
  birthDate: string | null;
  cpfHint: string | null;
  isMinor: boolean;
  phones: readonly C.PhoneInput[];
  email: string | null;
  /** O contato foi lido do cadastro. Sem a leitura, a tela não afirma que ele falta. */
  contactRead: boolean;
};
/** Um vínculo escolhido na ficha e ainda não gravado: vai no mesmo envio do cadastro (uma transação). */
export type DraftLink = {
  key: string;
  input: C.GuardianInput;
  /** Parecidos que a pessoa viu e confirmou que são outras pessoas. */
  acknowledged: string[];
  person: LinkPerson;
};

const legalFor = (relationship: C.GuardianRelationship) =>
  C.GUARDIAN_RELATIONSHIPS.find((r) => r.code === relationship)!.legalFor;

export type LegalCheck =
  { state: "ok" } | { state: "missing"; message: string } | { state: "conflict"; message: string };

/**
 * O que falta, ou o que impede, para este parentesco ser responsável legal. A regra é a dos contratos
 * (`isLegalRelationshipValidFor`); aqui só se explica a causa e como revisar. Nada é desmarcado sozinho.
 */
export function legalCheck(relationship: C.GuardianRelationship | "" | undefined, age: DependentAge): LegalCheck {
  if (!relationship) return { state: "missing", message: "Escolha o parentesco para conferir a representação legal." };
  const allowed = legalFor(relationship);
  const label = C.GUARDIAN_RELATIONSHIP_LABELS[relationship];
  if (allowed === "never")
    return {
      state: "conflict",
      message: `${label} não representa legalmente só pelo parentesco. Se houver tutela, guarda ou curatela, escolha esse parentesco e confira o documento.`,
    };
  if (age === "unknown")
    return {
      state: "missing",
      message: `Informe a data de nascimento do paciente: ela define se ${label.toLocaleLowerCase("pt-BR")} pode representar legalmente.`,
    };
  if (C.isLegalRelationshipValidFor(relationship, age === "minor")) return { state: "ok" };
  return {
    state: "conflict",
    message:
      age === "minor"
        ? "Curador representa adulto sob curatela. Para menor de idade, escolha mãe, pai, tutor ou guardião judicial."
        : `${label} representa legalmente só quem é menor de idade. Para adulto sob curatela, escolha Curador(a). Para manter só o pagamento, desmarque Responsável legal.`,
  };
}

/** Por que este vínculo não pode ser gravado agora. Vazio = pode. */
export function linkIssues(
  link: { relationship?: C.GuardianRelationship | ""; isLegal: boolean; isFinancial: boolean },
  age: DependentAge,
  /** Quem vai representar tem a data de nascimento (no cadastro novo, a falta aparece no próprio campo). */
  hasBirthDate: boolean,
): string[] {
  const issues: string[] = [];
  if (!link.relationship) issues.push("Escolha o parentesco.");
  if (!link.isLegal && !link.isFinancial) issues.push("Marque Responsável legal, Responsável financeiro ou os dois.");
  if (link.isLegal && link.relationship) {
    const legal = legalCheck(link.relationship, age);
    if (legal.state === "conflict") issues.push(legal.message);
    if (!hasBirthDate) issues.push("Falta a data de nascimento de quem vai representar.");
  }
  return issues;
}
/** O vínculo legal vale para a idade de hoje. Sem nascimento do paciente, ainda não dá para afirmar. */
export const legalNow = (link: { relationship: C.GuardianRelationship; isLegal: boolean }, age: DependentAge) =>
  link.isLegal && age !== "unknown" && C.isLegalRelationshipValidFor(link.relationship, age === "minor");

/** O contato de quem responde pela pessoa, sempre mascarado e com o canal. */
export function contactHint(person: Pick<LinkPerson, "phones" | "email">): string | null {
  const whatsapp = person.phones.find((p) => p.whatsapp);
  const phone = whatsapp ?? person.phones[0];
  if (phone?.number)
    return `${whatsapp ? "WhatsApp" : "Telefone"} ${C.maskPhone(C.normalizePhone(phone.number) ?? phone.number)}`;
  return person.email ? `E-mail ${C.maskEmail(person.email)}` : null;
}
/** Quem já tem vínculo gravado. O vínculo traz os telefones, não o e-mail: sem telefone, falta ler o cadastro. */
export const linkedPerson = (g: C.PatientRef): LinkPerson => ({
  name: g.displayName,
  birthDate: g.birthDate,
  cpfHint: g.cpfHint,
  isMinor: g.isMinor,
  phones: g.phones,
  email: null,
  contactRead: g.phones.length > 0,
});
export const contactText = (person: LinkPerson) =>
  contactHint(person) ?? (person.contactRead ? "Sem telefone nem e-mail no cadastro" : "Contato no cadastro da pessoa");
export const rolesLabel = (link: { isLegal: boolean; isFinancial: boolean }) =>
  [link.isLegal && "Responsável legal", link.isFinancial && "Responsável financeiro"].filter(Boolean).join(" e ") ||
  "Sem papel definido";

/** O que já foi digitado na busca serve para o cadastro novo. */
export function fromSearch(query: string, birthDate: string): Partial<C.NewPersonInput> {
  const text = query.trim();
  const digits = C.onlyDigits(text);
  const base: Partial<C.NewPersonInput> = birthDate ? { birthDate } : {};
  if (!text) return base;
  if (/\p{L}/u.test(text)) return { ...base, fullName: text.replace(/\s+/g, " ") };
  if (digits.length === 11 && C.CpfSchema.safeParse(digits).success) return { ...base, cpf: C.formatCpf(digits) };
  if (digits.length === 15) return { ...base, cns: C.formatCns(digits) };
  if (C.PhoneNumberSchema.safeParse(text).success) return { ...base, phones: [{ number: text, whatsapp: false }] };
  return base;
}
