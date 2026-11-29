import {
  type ConsentChannel,
  type CrmContactListItem,
  type CrmContactOutcome,
  CRM_CONTACT_COOLDOWN_DAYS,
  CRM_REACHED_OUTCOMES,
  normalizePersonName,
} from '@sl/contracts';

/*
 * Regras puras da lista de contatos do CRM (M11 modo A, ADR-0017). A API e os testes usam as mesmas.
 */

/** Telefones e e-mail de quem atende a ligação ou a mensagem. */
export interface ContactData {
  readonly phone1: string | null;
  readonly phone1Whatsapp: boolean;
  readonly phone2: string | null;
  readonly phone2Whatsapp: boolean;
  readonly email: string | null;
}

/** O que existe de contato (para o "pode contatar?" do M02, `consentStatuses`). */
export const contactFacts = (c: ContactData) => ({
  phone: c.phone1 !== null || c.phone2 !== null,
  whatsapp: (c.phone1 !== null && c.phone1Whatsapp) || (c.phone2 !== null && c.phone2Whatsapp),
  email: c.email !== null,
});

/**
 * Só os contatos dos canais autorizados: todos os telefones com ligação ou SMS; só os de WhatsApp quando o
 * WhatsApp é o único canal de telefone; o e-mail só com o canal e-mail.
 */
export function visibleContact(
  c: ContactData,
  channels: readonly ConsentChannel[],
): { phones: { number: string; whatsapp: boolean }[]; email: string | null } {
  const all = [
    c.phone1 !== null ? { number: c.phone1, whatsapp: c.phone1Whatsapp } : null,
    c.phone2 !== null ? { number: c.phone2, whatsapp: c.phone2Whatsapp } : null,
  ].filter((p): p is { number: string; whatsapp: boolean } => p !== null);
  const anyPhone = channels.includes('phone_call') || channels.includes('sms');
  const phones = anyPhone ? all : channels.includes('whatsapp') ? all.filter((p) => p.whatsapp) : [];
  return { phones, email: channels.includes('email') ? c.email : null };
}

/** O contato em que a pessoa foi alcançada a tira das listas por 30 dias (C10). */
export function inCooldown(outcome: CrmContactOutcome, at: Date, now: Date): boolean {
  if (!CRM_REACHED_OUTCOMES.includes(outcome)) return false;
  return now.getTime() - at.getTime() < CRM_CONTACT_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Ordem da lista: primeiro quem pode tomar a dose há mais tempo, depois pelo nome e pelo id. A chave entra
 * no cursor (cifrado: tem o nome).
 */
export const sortKeyOf = (item: Pick<CrmContactListItem, 'lines' | 'person'>): string => {
  const earliest = item.lines.reduce((min, l) => (l.dueFrom < min ? l.dueFrom : min), '9999-12-31');
  return `${earliest}|${normalizePersonName(item.person.name)}`;
};

export const compareItems = (a: { key: string; id: string }, b: { key: string; id: string }): number =>
  a.key === b.key ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.key < b.key ? -1 : 1;
