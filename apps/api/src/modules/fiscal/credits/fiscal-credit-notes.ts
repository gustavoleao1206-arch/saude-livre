import {
  FISCAL_CREDIT_INITIAL_STATUS,
  FISCAL_CREDIT_RULE_INFO,
  FISCAL_CREDIT_SINCE,
  type FiscalCreditFacts,
  fiscalCreditRule,
} from '@sl/contracts';
import type { FiscalDocumentCipher } from '../../../core/crypto/fiscal-document.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { dateColumn, dateOf } from '../../stock/stock-views.js';
import { serviceNoteTaxes } from '../national/adn-distribution.js';

/*
 * ADR-0054 §14: a nota de compra vira sugestão de crédito de CBS e IBS. A regra e a vigência ficam gravadas com a sugestão; o
 * crédito só vale depois que o Financeiro confirma.
 */

/** Notas de serviço lidas por transação. */
export const SERVICE_CREDIT_BATCH = 100;

const suggestionOf = (facts: FiscalCreditFacts) => {
  const rule = fiscalCreditRule(facts);
  const { suggestion, from } = FISCAL_CREDIT_RULE_INFO[rule];
  return { suggestion, rule, ruleFrom: dateColumn(from), status: FISCAL_CREDIT_INITIAL_STATUS[suggestion] };
};

export interface GoodsNoteForCredit {
  readonly id: string;
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly number: number;
  readonly issuedOn: string;
  readonly issuer: { readonly cnpj: string; readonly name: string; readonly taxRegime: string | null };
  readonly items: readonly {
    readonly itemNumber: number;
    readonly description: string;
    readonly ncm: string | null;
    readonly ibsCbs: { readonly cbsAmount: string | null; readonly ibsAmount: string | null } | null;
  }[];
}

/** Uma sugestão por item da NF-e de compra, na transação que guarda a nota. A transferência não é compra: não entra. */
export async function suggestGoodsCredits(tx: TenantTransactionClient, note: GoodsNoteForCredit): Promise<void> {
  if (note.issuedOn < FISCAL_CREDIT_SINCE) return;
  // CRT 1 e 2 (Simples Nacional) e 4 (MEI).
  const simples = ['1', '2', '4'].includes(note.issuer.taxRegime ?? '');
  await tx.fiscalCredit.createMany({
    data: note.items.map((item) => {
      const cbs = item.ibsCbs?.cbsAmount ?? null;
      const ibs = item.ibsCbs?.ibsAmount ?? null;
      return {
        tenantId: note.tenantId,
        legalEntityId: note.legalEntityId,
        nfeDocumentId: note.id,
        itemNumber: item.itemNumber,
        noteNumber: String(note.number),
        referenceOn: dateColumn(note.issuedOn),
        issuerCnpj: note.issuer.cnpj,
        issuerName: note.issuer.name,
        description: item.description,
        ncm: item.ncm,
        cbsHighlighted: cbs,
        ibsHighlighted: ibs,
        ...suggestionOf({ referenceOn: note.issuedOn, cbs, ibs, ncm: item.ncm, serviceCode: null, simples }),
      };
    }),
  });
}

/**
 * As NFS-e recebidas que ainda não têm sugestão, até um lote; devolve quantas leu. A busca chama depois de guardar as notas, e
 * o que faltar (uma queda no meio, as notas de antes desta versão) entra na rodada seguinte.
 */
export async function suggestServiceCredits(
  tx: TenantTransactionClient,
  cipher: FiscalDocumentCipher,
  owner: {
    readonly tenantId: string;
    readonly legalEntityId: string;
    readonly cnpj: string;
    readonly environment: string;
  },
): Promise<number> {
  const notes = await tx.fiscalDistributionDocument.findMany({
    where: {
      legalEntityId: owner.legalEntityId,
      environment: owner.environment,
      kind: 'note',
      role: 'received',
      status: 'active',
      competence: { gte: dateColumn(FISCAL_CREDIT_SINCE) },
      credit: null,
      // Entre estabelecimentos da mesma empresa não há incidência (art. 6º, II).
      NOT: { counterpartyKind: 'company', counterpartyDocument: { startsWith: owner.cnpj.slice(0, 8) } },
    },
    orderBy: { id: 'asc' },
    take: SERVICE_CREDIT_BATCH,
    select: {
      id: true,
      number: true,
      competence: true,
      counterpartyKind: true,
      counterpartyName: true,
      counterpartyDocument: true,
      serviceCode: true,
      xmlSealed: true,
    },
  });
  await tx.fiscalCredit.createMany({
    data: notes.map((note) => {
      const xml = cipher.openDistribution(
        { tenantId: owner.tenantId, legalEntityId: owner.legalEntityId, documentId: note.id },
        note.xmlSealed,
      );
      const { cbs, ibs, simples } = serviceNoteTaxes(xml);
      const referenceOn = dateOf(note.competence!);
      return {
        tenantId: owner.tenantId,
        legalEntityId: owner.legalEntityId,
        distributionDocumentId: note.id,
        noteNumber: note.number!,
        referenceOn: note.competence!,
        issuerCnpj: note.counterpartyKind === 'company' ? note.counterpartyDocument : null,
        issuerName: note.counterpartyName,
        // A descrição do serviço pode trazer dado pessoal: continua só no XML cifrado, que a tela da nota abre.
        description: 'Serviço tomado',
        serviceCode: note.serviceCode,
        cbsHighlighted: cbs,
        ibsHighlighted: ibs,
        ...suggestionOf({ referenceOn, cbs, ibs, ncm: null, serviceCode: note.serviceCode, simples }),
      };
    }),
    skipDuplicates: true,
  });
  return notes.length;
}
