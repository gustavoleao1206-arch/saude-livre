import { z } from 'zod';
import { UuidSchema } from './common.js';
import { type GuardianRelationship, isLegalRelationshipValidFor } from './patients.js';

/*
 * ADR-0065 (0.87.0): quem contrata, quem representa e quem assume a dívida de CADA pacote vendido.
 * O item da venda é o contrato. O cadastro só sugere; a escolha fica na contratação e não muda os outros pacotes da
 * família. O pagador continua sendo o da venda (`Sale.payer`): pagar não torna ninguém representante nem devedor.
 */

const ContractPersonSchema = z.object({ personId: UuidSchema, name: z.string() });

/** As pessoas escolhidas para um pacote. Ausente no pedido = mantém as já escolhidas; nulo = limpa a escolha. */
export const PackagePartiesRequestSchema = z
  .object({
    /** Quem contrata (o próprio paciente, o representante legal ou outra pessoa). */
    contractorPersonId: z.uuid({ error: 'Escolha quem contrata' }).nullable().default(null),
    /** Representante legal do beneficiário, entre os vínculos legais que valem hoje. */
    legalRepresentativePersonId: z.uuid({ error: 'Escolha o representante legal' }).nullable().default(null),
    /**
     * Outra pessoa que assume a dívida no lugar do contratante e assina como responsável financeiro (cláusula 9).
     * Nulo = o contratante responde pela dívida. A mesma pessoa do contratante vale como nulo.
     */
    debtAssumedByPersonId: z.uuid({ error: 'Escolha quem assume a dívida' }).nullable().default(null),
  })
  .meta({ id: 'PackagePartiesRequest' });
export type PackagePartiesRequest = z.input<typeof PackagePartiesRequestSchema>;
export type PackagePartiesInput = z.output<typeof PackagePartiesRequestSchema>;

/** Uma só identificação quando quem contrata é quem assume a dívida: não há segundo devedor nem segundo convite. */
export const normalizePackageParties = (v: PackagePartiesInput): PackagePartiesInput =>
  v.debtAssumedByPersonId !== null && v.debtAssumedByPersonId === v.contractorPersonId
    ? { ...v, debtAssumedByPersonId: null }
    : v;

/** As escolhas gravadas no item do pacote, só com os nomes de exibição. */
export const PackagePartiesSchema = z
  .object({
    contractor: ContractPersonSchema.nullable(),
    legalRepresentative: ContractPersonSchema.nullable(),
    debtAssumedBy: ContractPersonSchema.nullable(),
    /** Trava otimista da contratação (separada da versão da venda). */
    version: z.number().int().min(1),
  })
  .meta({ id: 'PackageParties' });
export type PackageParties = z.infer<typeof PackagePartiesSchema>;

export const PACKAGE_TERM_DOCUMENT_STATUSES = ['sent', 'signed', 'cancelled'] as const;
export const PackageTermDocumentStatusSchema = z.enum(PACKAGE_TERM_DOCUMENT_STATUSES);
export type PackageTermDocumentStatus = z.infer<typeof PackageTermDocumentStatusSchema>;
export const PACKAGE_TERM_DOCUMENT_STATUS_LABELS: Record<PackageTermDocumentStatus, string> = {
  sent: 'Aguardando assinaturas',
  signed: 'Assinado',
  cancelled: 'Convites cancelados',
};

// ---------------------------------------------------------------- sugestões do cadastro

/** O que as sugestões precisam do cadastro do beneficiário (`Patient` da ficha serve). */
export interface PartySuggestionSource {
  readonly id: string;
  readonly displayName: string;
  readonly birthDate: string | null;
  readonly isMinor: boolean;
  readonly guardians: readonly {
    readonly relationship: GuardianRelationship;
    readonly isLegal: boolean;
    readonly isFinancial: boolean;
    readonly legalEffective: boolean;
    readonly endedAt: string | null;
    readonly guardian: {
      readonly id: string;
      readonly displayName: string;
      readonly status: string;
      readonly isMinor: boolean;
    };
  }[];
}
export interface PartySuggestion {
  readonly personId: string;
  readonly name: string;
  readonly relationship: GuardianRelationship | null;
}
export interface PartySuggestions {
  /** O próprio paciente pode contratar (maior de idade, sem curador). Sem o nascimento no cadastro, não se sabe. */
  readonly self: PartySuggestion | null;
  readonly legalRepresentatives: readonly PartySuggestion[];
  readonly financialGuardians: readonly PartySuggestion[];
  /** A representação é necessária (menor, ou adulto com curador). */
  readonly representationRequired: boolean;
  /** Falta a data de nascimento: sem ela o cadastro não diz se a pessoa pode contratar por si. */
  readonly birthDateMissing: boolean;
}

/**
 * Uma regra só para o orçamento, a venda, os pacotes vendidos e o termo. O vínculo encerrado, o de pessoa inativa e o
 * que deixou de valer pela idade não entram. O vínculo financeiro é só um nome oferecido: não vira dívida.
 */
export function packagePartySuggestions(patient: PartySuggestionSource): PartySuggestions {
  const active = patient.guardians.filter((l) => l.endedAt === null && l.guardian.status === 'active');
  const of = (l: (typeof active)[number]): PartySuggestion => ({
    personId: l.guardian.id,
    name: l.guardian.displayName,
    relationship: l.relationship,
  });
  const legal = active.filter(
    (l) => l.isLegal && l.legalEffective && isLegalRelationshipValidFor(l.relationship, patient.isMinor),
  );
  const representationRequired = patient.isMinor || legal.length > 0;
  const birthDateMissing = patient.birthDate === null;
  return {
    self:
      representationRequired || birthDateMissing
        ? null
        : { personId: patient.id, name: patient.displayName, relationship: null },
    legalRepresentatives: legal.map(of),
    financialGuardians: active.filter((l) => l.isFinancial && !l.guardian.isMinor).map(of),
    representationRequired,
    birthDateMissing,
  };
}

/**
 * O preenchimento de um clique. Só existe quando não há dúvida: o próprio adulto, ou um único representante legal. Com
 * mais de um, a tela pede a escolha. A dívida fica sempre com quem contrata: outra pessoa só a assume por escolha.
 */
export function oneClickParties(suggestions: PartySuggestions): PackagePartiesInput | null {
  if (suggestions.self) {
    return {
      contractorPersonId: suggestions.self.personId,
      legalRepresentativePersonId: null,
      debtAssumedByPersonId: null,
    };
  }
  const [only, ...others] = suggestions.legalRepresentatives;
  if (!only || others.length > 0) return null;
  return {
    contractorPersonId: only.personId,
    legalRepresentativePersonId: only.personId,
    debtAssumedByPersonId: null,
  };
}
