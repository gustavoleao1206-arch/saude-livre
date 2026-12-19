import { centsToMoney, formatFiscalCpf, moneyToCents, type FiscalNoteTaxes } from '@sl/contracts';
import type { FiscalDocumentCipher } from '../../core/crypto/fiscal-document.js';
import type { PiiCipher } from '../../core/crypto/pii.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  competenceOf,
  describe,
  descriptionSettingsOf,
  loadSaleContent,
  noteTaxes,
  taxRulesFor,
} from './fiscal-content.js';
import { noteFacts } from './fiscal-notes.js';
import { approximateRatesFor } from './ibpt/ibpt-rates.js';

/*
 * Retrato fiscal da nota (ADR-0049 §4.3): na hora de emitir, a fila grava o que a nota vai descrever (a descrição, as
 * linhas com os lotes e os tributos da competência), só com inclusão, e a nota passa a apontar para ele. O emissor usa
 * só o retrato: mudar o cadastro da vacina, o lote ou o preço depois não muda a nota. O reenvio depois de uma rejeição
 * monta outro retrato; o reenvio depois de um erro passageiro reusa o mesmo (a DPS já reservada leva a mesma descrição).
 */

export interface FrozenNote {
  readonly snapshotId: string;
  readonly description: string;
  readonly additionalInfo: string | null;
  readonly taxes: FiscalNoteTaxes;
}

export type FreezeOutcome =
  | { readonly kind: 'frozen'; readonly note: FrozenNote }
  /** A nota espera a aplicação das doses de aplicação imediata (até o limite configurado). */
  | { readonly kind: 'wait'; readonly until: Date }
  /** A descrição não fecha (total, lote sem validade, texto longo demais): a nota é rejeitada com o motivo. */
  | { readonly kind: 'invalid'; readonly code: string; readonly message: string }
  /** A DPS já foi reservada com um retrato que não vale mais: só consulta, nunca envia de novo. */
  | { readonly kind: 'consult' }
  /** Falha inesperada ao montar o retrato: a nota volta à fila com espera (nada foi ao emissor). */
  | { readonly kind: 'error' };

/** Dose de pacote estornada antes da emissão (ADR-0055 §4); o gatilho da aplicação procura por este código. */
export const DOSE_REVERSED_CODE = 'DOSE-ESTORNADA';

const DOSE_REVERSED: FreezeOutcome = {
  kind: 'invalid',
  code: DOSE_REVERSED_CODE,
  message: 'A dose foi estornada antes da emissão. Se ela for aplicada de novo, a nota volta para a fila.',
};
const NOTE_OUTDATED: FreezeOutcome = {
  kind: 'invalid',
  code: 'NOTA-DESATUALIZADA',
  message: 'A venda mudou depois que a nota foi preparada. Reenvie a nota: ela é refeita com os dados de agora.',
};

/** Espera curta entre as conferências da aplicação (a nota volta à fila sem contar tentativa). */
const WAIT_STEP_MS = 5 * 60_000;

const m2 = (v: { toFixed(d: number): string }) => v.toFixed(2);

export async function freezeDocument(
  tx: TenantTransactionClient,
  input: {
    readonly tenantId: string;
    readonly documentId: string;
    /** A tentativa só consulta a DPS reservada: o retrato é o que foi transmitido. */
    readonly consultOnly: boolean;
    readonly now: Date;
    readonly cipher: PiiCipher;
    readonly textCipher: FiscalDocumentCipher;
  },
): Promise<FreezeOutcome> {
  const doc = await tx.fiscalDocument.findUniqueOrThrow({
    where: { id: input.documentId },
    select: {
      id: true,
      status: true,
      saleId: true,
      unitId: true,
      legalEntityId: true,
      amount: true,
      issRate: true,
      takerKind: true,
      createdAt: true,
      entitlementId: true,
      snapshotId: true,
      dpsId: true,
    },
  });
  if (doc.snapshotId) {
    // Entre uma tentativa e outra, a dose pode ter sido estornada ou o valor pode ter mudado (ADR-0055 §4). Com a DPS já
    // reservada, a nota pode ter sido aceita: a fila só consulta. Sem ela, nada saiu, e o retrato velho não é emitido.
    if (!input.consultOnly) {
      const facts = (await noteFacts(tx, [doc.id])).get(doc.id);
      const reversed = !!facts?.entitlementId && !facts.applicationId;
      const changed =
        !!facts &&
        ((facts.notedApplicationId !== null && facts.notedApplicationId !== facts.applicationId) ||
          (facts.amount !== null && !facts.amount.equals(doc.amount)));
      if (reversed || changed) {
        if (doc.dpsId) return { kind: 'consult' };
        return reversed ? DOSE_REVERSED : NOTE_OUTDATED;
      }
    }
    const snap = await tx.fiscalDocumentSnapshot.findUniqueOrThrow({ where: { id: doc.snapshotId } });
    const text = snapshotText(snap, input.textCipher, { tenantId: input.tenantId, legalEntityId: doc.legalEntityId });
    return {
      kind: 'frozen',
      note: { snapshotId: snap.id, ...text, taxes: snap.taxes as unknown as FiscalNoteTaxes },
    };
  }
  const settings = await tx.fiscalSettings.findFirstOrThrow({ where: { legalEntityId: doc.legalEntityId } });
  const unit = await tx.unit.findUniqueOrThrow({ where: { id: doc.unitId }, select: { timezone: true } });
  const descSettings = await descriptionSettingsOf(tx, doc.legalEntityId, settings.serviceDescription);
  const sale = await tx.sale.findUniqueOrThrow({ where: { id: doc.saleId }, select: { packageNoteTiming: true } });
  const content = await loadSaleContent(tx, input.tenantId, doc.saleId, {
    scope: { entitlementId: doc.entitlementId, withoutPackages: sale.packageNoteTiming === 'application' },
    fields: descSettings.fields,
    timezone: unit.timezone,
    cipher: input.cipher,
  });

  // A nota da dose (ADR-0055 §4) só sai com a aplicação valendo, e o dia dela é a competência. Estornada antes de emitir,
  // a nota é rejeitada com este código e volta à fila sozinha se a dose for aplicada de novo.
  let dose: { appliedAt: Date } | null = null;
  if (doc.entitlementId) {
    const applicationId = content.refs[0]?.applicationId;
    if (!applicationId) {
      return DOSE_REVERSED;
    }
    dose = await tx.vaccineApplication.findUniqueOrThrow({
      where: { id: applicationId },
      select: { appliedAt: true },
    });
  }

  // Espera pela aplicação (padrão 0 = não espera): só as doses de aplicação imediata, nunca as de pacote ou futuras.
  if (settings.applicationWaitMinutes > 0 && content.pendingApplications > 0) {
    const deadline = new Date(doc.createdAt.getTime() + settings.applicationWaitMinutes * 60_000);
    if (input.now < deadline) {
      const appliedIds = content.refs.filter((r) => r.applicationId).map((r) => r.entitlementId);
      const immediate = await tx.doseEntitlement.count({
        where: {
          saleId: doc.saleId,
          status: { notIn: ['cancelled', 'applied'] },
          intent: 'immediate',
          packageItemPosition: null,
          id: { notIn: appliedIds.filter((v): v is string => v !== null) },
        },
      });
      if (immediate > 0) {
        return { kind: 'wait', until: new Date(Math.min(deadline.getTime(), input.now.getTime() + WAIT_STEP_MS)) };
      }
    }
  }

  const amountCents = moneyToCents(m2(doc.amount));
  const competence = competenceOf(unit.timezone, dose?.appliedAt ?? doc.createdAt);
  const approximate = await approximateRatesFor(tx, settings, competence);
  const described = describe(descSettings, content, amountCents, approximate, false);
  if (!described.ok) {
    return {
      kind: 'invalid',
      code: 'description_invalid',
      message: described.errors
        .map((e) => e.message)
        .join(' | ')
        .slice(0, 1000),
    };
  }
  const rules = await taxRulesFor(tx, competence, settings.municipalityCode, settings.ibsCbsClassCode);
  const taxes = noteTaxes({
    competence,
    amountCents,
    issRate: m2(doc.issRate),
    issWithheld: settings.issWithheld && doc.takerKind === 'company',
    rules,
    approximate,
  });

  // LGPD: com o CPF do paciente na descrição, o banco guarda a cópia legível com o CPF mascarado e o texto completo
  // (o que vai ao emissor) cifrado.
  const cpfs = content.entries.map((e) => e.patient?.cpf).filter((c): c is string => !!c);
  const mask = (t: string | null) =>
    t === null ? null : cpfs.reduce((acc, c) => acc.replaceAll(formatFiscalCpf(c, false), formatFiscalCpf(c, true)), t);
  const sealed =
    cpfs.length > 0
      ? input.textCipher.sealSnapshotText(
          { tenantId: input.tenantId, legalEntityId: doc.legalEntityId, documentId: doc.id },
          JSON.stringify({ description: described.description, additionalInfo: described.additionalInfo }),
        )
      : null;
  const snapshot = await tx.fiscalDocumentSnapshot.create({
    data: {
      tenantId: input.tenantId,
      documentId: doc.id,
      legalEntityId: doc.legalEntityId,
      competence: new Date(`${competence}T00:00:00Z`),
      description: mask(described.description)!,
      additionalInfo: mask(described.additionalInfo),
      sealedText: sealed,
      mode: described.mode,
      grossAmount: centsToMoney(content.grossCents),
      discountAmount: centsToMoney(content.discountCents),
      totalAmount: centsToMoney(content.totalCents),
      taxes: {
        ...taxes,
        // Registra os parâmetros usados na competência, sem depender da configuração atual para auditar o passado.
        establishment: {
          version: settings.version,
          regime: settings.taxRegime,
          specialRegime: settings.specialTaxRegime,
          municipality: settings.municipalityCode,
          incidenceMunicipality: settings.incidenceMunicipalityCode,
          issuerChannel: settings.issuerChannel,
          environment: settings.nationalEnvironment,
          nbsCode: settings.nbsCode,
          municipalTaxCode: settings.municipalTaxCode,
          cst: settings.ibsCbsCst,
          classCode: settings.ibsCbsClassCode,
          operationIndicator: settings.ibsCbsOperationIndicator,
        },
      },
      taxRateId: taxes.ibsCbs ? rules.rate?.id : null,
      taxClassificationId: taxes.ibsCbs ? rules.classification?.id : null,
      descriptionVersion: descSettings.version,
    },
    select: { id: true },
  });
  await tx.fiscalDocumentSnapshotItem.createMany({
    data: content.entries.map((e, i) => {
      const ref = content.refs[i]!;
      return {
        tenantId: input.tenantId,
        snapshotId: snapshot.id,
        position: i + 1,
        kind: e.kind,
        saleItemId: ref.saleItemId,
        entitlementId: ref.entitlementId,
        applicationId: ref.applicationId,
        vaccineId: ref.vaccineId,
        productId: ref.productId,
        lotId: ref.lotId,
        name: e.name.slice(0, 300),
        manufacturer: e.manufacturer,
        lotNumber: e.lotNumber,
        expiresOn: e.expiresOn ? new Date(`${e.expiresOn}T00:00:00Z`) : null,
        applied: e.applied,
        appliedOn: e.appliedOn ? new Date(`${e.appliedOn}T00:00:00Z`) : null,
        packageName: e.packageName,
        quantity: e.quantity,
        unitPrice: centsToMoney(e.unitPriceCents),
        discount: centsToMoney(e.discountCents),
        total: centsToMoney(e.totalCents),
      };
    }),
  });
  // A nota passa a apontar o retrato; com regra do IBS/CBS vigente, os valores da nota são os do retrato (efetivas).
  await tx.fiscalDocument.update({
    where: { id: doc.id },
    data: {
      snapshotId: snapshot.id,
      ...(dose ? { competenceAt: dose.appliedAt } : {}),
      issAmount: taxes.iss.amount,
      ...(taxes.ibsCbs
        ? {
            cbsRate: taxes.ibsCbs.cbs.effectiveRate,
            cbsAmount: taxes.ibsCbs.cbs.amount,
            ibsRate: centsToMoney(
              moneyToCents(taxes.ibsCbs.ibsState.effectiveRate) + moneyToCents(taxes.ibsCbs.ibsMunicipal.effectiveRate),
            ),
            ibsAmount: centsToMoney(
              moneyToCents(taxes.ibsCbs.ibsState.amount) + moneyToCents(taxes.ibsCbs.ibsMunicipal.amount),
            ),
          }
        : {}),
      updatedAt: input.now,
    },
  });
  return {
    kind: 'frozen',
    note: {
      snapshotId: snapshot.id,
      description: described.description,
      additionalInfo: described.additionalInfo,
      taxes,
    },
  };
}

/**
 * O texto que vai ao emissor: o completo, decifrado, quando a descrição leva o CPF do paciente; senão, o do banco.
 */
export function snapshotText(
  snap: { documentId: string; description: string; additionalInfo: string | null; sealedText: Uint8Array | null },
  cipher: FiscalDocumentCipher,
  owner: { tenantId: string; legalEntityId: string },
): { description: string; additionalInfo: string | null } {
  if (!snap.sealedText) return { description: snap.description, additionalInfo: snap.additionalInfo };
  const full = JSON.parse(cipher.openSnapshotText({ ...owner, documentId: snap.documentId }, snap.sealedText)) as {
    description: string;
    additionalInfo: string | null;
  };
  return { description: full.description, additionalInfo: full.additionalInfo };
}
