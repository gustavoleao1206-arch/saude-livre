import type { AppointmentContactPerson } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { ageFacts, displayNameOf, isoDateOf } from '../patients/patient-rules.js';
import { contactPersonOf, type GuardianLink, type PersonContact, phonesOf, whatsappOf } from './appointment-rules.js';

const CONTACT_SELECT = {
  id: true,
  fullName: true,
  socialName: true,
  status: true,
  phone1: true,
  phone1Whatsapp: true,
  phone2: true,
  phone2Whatsapp: true,
} as const;

export interface PersonFacts {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly age: number | null;
  readonly isMinor: boolean;
  /** Quem atende e recebe as mensagens (a pessoa ou o responsável legal); nulo no menor sem responsável legal. */
  readonly contact: { person: PersonContact; relation: 'self' | 'guardian' } | null;
}

/** A pessoa, a idade e quem atende por ela (regra 1), de várias pessoas de uma vez. */
export async function peopleFacts(
  tx: TenantTransactionClient,
  personIds: readonly string[],
  today: string,
): Promise<Map<string, PersonFacts>> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return new Map();
  const people = await tx.patient.findMany({
    where: { id: { in: ids } },
    select: { ...CONTACT_SELECT, birthDate: true },
  });
  const links = await tx.patientGuardian.findMany({
    where: { patientId: { in: ids }, endedAt: null },
    select: {
      patientId: true,
      guardianId: true,
      relationship: true,
      isLegal: true,
      createdAt: true,
      guardian: { select: CONTACT_SELECT },
    },
  });
  const result = new Map<string, PersonFacts>();
  for (const p of people) {
    const { age, isMinor } = ageFacts(isoDateOf(p.birthDate), today);
    const own: GuardianLink[] = links.filter((l) => l.patientId === p.id);
    result.set(p.id, {
      id: p.id,
      name: displayNameOf(p),
      status: p.status,
      age,
      isMinor,
      contact: contactPersonOf(p, isMinor, own),
    });
  }
  return result;
}

/** As pessoas que pediram para não receber as mensagens do serviço pelo WhatsApp (regra 11). */
export async function optedOutOf(tx: TenantTransactionClient, personIds: readonly string[]): Promise<Set<string>> {
  if (personIds.length === 0) return new Set();
  const rows = await tx.serviceMessageOptOut.findMany({
    where: { personId: { in: [...new Set(personIds)] }, channel: 'whatsapp', endedAt: null },
    select: { personId: true },
  });
  return new Set(rows.map((r) => r.personId));
}

/** Quem atende, como a recepção vê na lista de pendências. */
export function contactView(facts: PersonFacts, optedOut: ReadonlySet<string>): AppointmentContactPerson | null {
  if (!facts.contact) return null;
  const p = facts.contact.person;
  return {
    personId: p.id,
    name: displayNameOf(p),
    relation: facts.contact.relation,
    phones: phonesOf(p),
    whatsappOptedOut: optedOut.has(p.id),
  };
}

export const hasWhatsapp = (facts: PersonFacts): boolean =>
  facts.contact !== null && whatsappOf(facts.contact.person) !== null;
