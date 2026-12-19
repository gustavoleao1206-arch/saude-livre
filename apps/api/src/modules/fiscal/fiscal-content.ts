import {
  allocateLargestRemainder,
  approximateTaxesCents,
  approximateTaxesText,
  buildFiscalDescription,
  centsToMoney,
  computeIbsCbs,
  FISCAL_DEFAULT_ITEM_TEMPLATE,
  FISCAL_DEFAULT_NOTE_TEMPLATE,
  FISCAL_DEFAULT_SERVICE_DESCRIPTION,
  FISCAL_DESCRIPTION_DEFAULT_FIELDS,
  type FiscalDescriptionEntry,
  type FiscalDescriptionField,
  type FiscalDescriptionResult,
  type FiscalDescriptionSettings,
  type FiscalNoteTaxes,
  fiscalIssCents,
  moneyToCents,
} from '@sl/contracts';
import type { PiiCipher } from '../../core/crypto/pii.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { FiscalTaxClassification, FiscalTaxRate } from '../../generated/prisma/client.js';
import { todayIn } from '../patients/patient-rules.js';

/*
 * Conteúdo da nota (ADR-0049): as entradas da venda (uma por dose; uma por item de serviço), com o lote da aplicação
 * registrada, a descrição montada pelas funções de `@sl/contracts` (as mesmas da prévia na tela) e os tributos da
 * competência pelas regras vigentes. Nada aqui grava: o retrato (`fiscal-snapshot.ts`) e a prévia usam o resultado.
 */

const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));
const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
const pct = (v: { toFixed(d: number): string } | null | undefined): string => (v ? v.toFixed(2) : '0.00');

/** De onde veio cada entrada (para o retrato: o vínculo venda → item → dose → aplicação → lote). */
export interface ContentRef {
  readonly saleItemId: string;
  readonly entitlementId: string | null;
  readonly applicationId: string | null;
  readonly vaccineId: string | null;
  readonly productId: string | null;
  readonly lotId: string | null;
}

export interface SaleContent {
  readonly entries: FiscalDescriptionEntry[];
  readonly refs: ContentRef[];
  readonly grossCents: bigint;
  readonly discountCents: bigint;
  readonly totalCents: bigint;
  /** Doses ainda sem aplicação (a nota diz "a registrar na aplicação"). */
  readonly pendingApplications: number;
}

/** O que a nota cobre (ADR-0055 §4): a venda, a venda sem os pacotes ou uma dose de pacote. */
export interface NoteScope {
  readonly entitlementId: string | null;
  readonly withoutPackages: boolean;
}
export const WHOLE_SALE: NoteScope = { entitlementId: null, withoutPackages: false };

interface LoadOptions {
  /** Padrão: a venda inteira. */
  readonly scope?: NoteScope;
  /** Campos ligados: os dados pessoais só são lidos se o campo estiver ligado. */
  readonly fields: readonly FiscalDescriptionField[];
  readonly timezone: string;
  readonly cipher: PiiCipher;
}

/**
 * As entradas da nota, com o lote de cada dose aplicada (aplicação estornada não conta). Na nota de uma dose, o valor é
 * a parte dela no item, com todas as doses do item no rateio (o mesmo da função `sale_dose_amounts` do banco).
 */
export async function loadSaleContent(
  tx: TenantTransactionClient,
  tenantId: string,
  saleId: string,
  opts: LoadOptions,
): Promise<SaleContent> {
  const scope = opts.scope ?? WHOLE_SALE;
  const items = await tx.saleItem.findMany({
    where: { saleId },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      itemKind: true,
      vaccineId: true,
      serviceId: true,
      packageId: true,
      quantity: true,
      cancelledQuantity: true,
      listPrice: true,
      discountAmount: true,
      total: true,
    },
  });
  const doses = await tx.doseEntitlement.findMany({
    where: { saleId, status: { not: 'cancelled' } },
    orderBy: [{ doseIndex: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      saleItemId: true,
      vaccineId: true,
      beneficiaryPersonId: true,
      listPrice: true,
      allocatedAmount: true,
      packageItemPosition: true,
    },
  });
  const applications = doses.length
    ? await tx.vaccineApplication.findMany({
        where: { entitlementId: { in: doses.map((d) => d.id) }, reversedAt: null },
        orderBy: { appliedAt: 'desc' },
        select: { id: true, entitlementId: true, productId: true, lotId: true, appliedAt: true },
      })
    : [];
  const appByDose = new Map<string, (typeof applications)[number]>();
  for (const a of applications) if (!appByDose.has(a.entitlementId)) appByDose.set(a.entitlementId, a);

  const vaccineIds = [...new Set([...items.map((i) => i.vaccineId), ...doses.map((d) => d.vaccineId)])].filter(
    (v): v is string => v !== null,
  );
  const [vaccines, products, lots, services, packages] = await Promise.all([
    tx.vaccine.findMany({ where: { id: { in: vaccineIds } }, select: { id: true, name: true } }),
    tx.vaccineProduct.findMany({
      where: { id: { in: [...new Set(applications.map((a) => a.productId))] } },
      select: { id: true, tradeName: true, manufacturer: true },
    }),
    tx.stockLot.findMany({
      where: { id: { in: [...new Set(applications.map((a) => a.lotId))] } },
      select: { id: true, lotNumber: true, expiresOn: true },
    }),
    tx.saleService.findMany({
      where: { id: { in: items.map((i) => i.serviceId).filter((v): v is string => v !== null) } },
      select: { id: true, name: true },
    }),
    tx.vaccinePackage.findMany({
      where: { id: { in: items.map((i) => i.packageId).filter((v): v is string => v !== null) } },
      select: { id: true, name: true },
    }),
  ]);
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  const vaccineById = byId(vaccines);
  const productById = byId(products);
  const lotById = byId(lots);
  const serviceById = byId(services);
  const packageById = byId(packages);

  const patients = await loadPatients(tx, tenantId, doses, opts);

  const entries: FiscalDescriptionEntry[] = [];
  const refs: ContentRef[] = [];
  let pendingApplications = 0;

  for (const item of items) {
    if (item.quantity === item.cancelledQuantity) continue;
    if (
      scope.entitlementId === null ? scope.withoutPackages && item.itemKind === 'package' : item.itemKind !== 'package'
    )
      continue;
    const itemTotal = cents(item.total);
    if (item.itemKind === 'service') {
      const quantity = item.quantity - item.cancelledQuantity;
      const unit = cents(item.listPrice);
      entries.push({
        kind: 'service',
        name: serviceById.get(item.serviceId ?? '')?.name ?? 'Serviço',
        manufacturer: null,
        lotNumber: null,
        expiresOn: null,
        applied: false,
        appliedOn: null,
        quantity,
        unitPriceCents: unit,
        discountCents: unit * BigInt(quantity) - itemTotal,
        totalCents: itemTotal,
        packageName: null,
        patient: null,
      });
      refs.push({
        saleItemId: item.id,
        entitlementId: null,
        applicationId: null,
        vaccineId: null,
        productId: null,
        lotId: null,
      });
      continue;
    }
    const itemDoses = doses.filter((d) => d.saleItemId === item.id);
    if (itemDoses.length === 0) continue;
    // O valor líquido do item (já com os descontos e os cancelamentos) rateado entre as doses ativas: igual na
    // avulsa; pelo valor de cada dose no pacote.
    const isPackage = item.itemKind === 'package';
    const listPrices = itemDoses.map((d) => (isPackage ? cents(d.listPrice ?? 0) : cents(item.listPrice)));
    const weights = isPackage
      ? itemDoses.map((d) => cents(d.allocatedAmount ?? d.listPrice ?? 0))
      : itemDoses.map(() => 1n);
    const shares = allocateLargestRemainder(
      itemTotal,
      weights.every((w) => w === 0n) ? itemDoses.map(() => 1n) : weights,
    );
    itemDoses.forEach((dose, index) => {
      if (scope.entitlementId !== null && dose.id !== scope.entitlementId) return;
      const application = appByDose.get(dose.id);
      const product = application ? productById.get(application.productId) : undefined;
      const lot = application ? lotById.get(application.lotId) : undefined;
      const applied = Boolean(application && lot);
      if (!applied) pendingApplications += 1;
      const total = shares[index] ?? 0n;
      const unit = listPrices[index] ?? 0n;
      // Preço de tabela menor que o valor rateado (ex.: pacote sem preço por dose): a linha mostra o valor líquido.
      const unitPrice = unit >= total ? unit : total;
      entries.push({
        kind: 'vaccine',
        name: (applied && product?.tradeName) || (vaccineById.get(dose.vaccineId)?.name ?? 'Vacina'),
        manufacturer: applied ? (product?.manufacturer ?? null) : null,
        lotNumber: applied ? lot!.lotNumber : null,
        expiresOn: applied ? isoDate(lot!.expiresOn) : null,
        applied,
        appliedOn: applied ? todayIn(opts.timezone, application!.appliedAt) : null,
        quantity: 1,
        unitPriceCents: unitPrice,
        discountCents: unitPrice - total,
        totalCents: total,
        packageName: isPackage ? (packageById.get(item.packageId ?? '')?.name ?? null) : null,
        patient: dose.beneficiaryPersonId ? (patients.get(dose.beneficiaryPersonId) ?? null) : null,
      });
      refs.push({
        saleItemId: item.id,
        entitlementId: dose.id,
        applicationId: applied ? application!.id : null,
        vaccineId: dose.vaccineId,
        productId: applied ? application!.productId : null,
        lotId: applied ? application!.lotId : null,
      });
    });
  }
  const grossCents = entries.reduce((s, e) => s + e.unitPriceCents * BigInt(e.quantity), 0n);
  const totalCents = entries.reduce((s, e) => s + e.totalCents, 0n);
  return { entries, refs, grossCents, discountCents: grossCents - totalCents, totalCents, pendingApplications };
}

/** Os beneficiários, só com os campos pessoais ligados (LGPD: por padrão nada é lido). */
async function loadPatients(
  tx: TenantTransactionClient,
  tenantId: string,
  doses: readonly { beneficiaryPersonId: string | null }[],
  opts: LoadOptions,
) {
  const out = new Map<string, NonNullable<FiscalDescriptionEntry['patient']>>();
  const wanted = (f: FiscalDescriptionField) => opts.fields.includes(f);
  if (!wanted('patient_name') && !wanted('patient_cpf') && !wanted('patient_birth_date')) return out;
  const ids = [...new Set(doses.map((d) => d.beneficiaryPersonId).filter((v): v is string => v !== null))];
  if (ids.length === 0) return out;
  const rows = await tx.patient.findMany({
    where: { id: { in: ids } },
    select: { id: true, fullName: true, socialName: true, birthDate: true, cpfCiphertext: true },
  });
  for (const p of rows) {
    out.set(p.id, {
      name: p.socialName ?? p.fullName,
      cpf:
        wanted('patient_cpf') && p.cpfCiphertext
          ? opts.cipher.open({ tenantId, patientId: p.id }, 'cpf', p.cpfCiphertext)
          : null,
      birthDate: wanted('patient_birth_date') && p.birthDate ? isoDate(p.birthDate) : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------- configuração e regras

/** A configuração da descrição do CNPJ (ou os padrões, se ainda não gravada). */
export async function descriptionSettingsOf(
  tx: TenantTransactionClient,
  legalEntityId: string,
  serviceDescription: string | null,
): Promise<FiscalDescriptionSettings & { readonly version: number | null }> {
  const row = await tx.fiscalDescriptionSettings.findFirst({ where: { legalEntityId } });
  return {
    serviceDescription: serviceDescription?.trim() || FISCAL_DEFAULT_SERVICE_DESCRIPTION,
    noteTemplate: row?.noteTemplate ?? FISCAL_DEFAULT_NOTE_TEMPLATE,
    itemTemplate: row?.itemTemplate ?? FISCAL_DEFAULT_ITEM_TEMPLATE,
    fields: (row?.fields ?? [...FISCAL_DESCRIPTION_DEFAULT_FIELDS]) as FiscalDescriptionField[],
    groupItems: row?.groupItems ?? true,
    version: row?.version ?? null,
  };
}

export interface TaxRules {
  readonly rate: {
    readonly id: string;
    readonly cbs: string;
    readonly ibsState: string;
    readonly ibsMunicipal: string;
    readonly excludeIss: boolean;
    readonly excludePisCofins: boolean;
    readonly addsToNoteTotal: boolean;
    readonly legalBasis: string;
  } | null;
  readonly classification: {
    readonly id: string;
    readonly cst: string;
    readonly classCode: string;
    readonly cbs: string;
    readonly ibsState: string;
    readonly ibsMunicipal: string;
    readonly nbsCodes: readonly string[];
    readonly legalBasis: string;
  } | null;
}

/**
 * As regras do IBS e da CBS de qualquer dia: a alíquota do município (ou a geral, sem município) e a classificação do CNPJ.
 * Sem regra cadastrada, nulo (a nota segue com a alíquota fixa antiga e o diagnóstico avisa).
 */
export async function taxRuleBook(
  tx: TenantTransactionClient,
  municipalityCode: string | null,
  classCode: string | null,
): Promise<(day: string) => TaxRules> {
  const [rates, classifications] = [
    await tx.fiscalTaxRate.findMany({
      where: { revokedAt: null, OR: [{ municipalityCode: null }, ...(municipalityCode ? [{ municipalityCode }] : [])] },
      orderBy: { validFrom: 'desc' },
    }),
    classCode
      ? await tx.fiscalTaxClassification.findMany({
          where: { revokedAt: null, classCode },
          orderBy: { validFrom: 'desc' },
        })
      : [],
  ];
  return (day) => {
    const at = (r: { validFrom: Date; validTo: Date | null }) =>
      isoDate(r.validFrom) <= day && (r.validTo === null || isoDate(r.validTo) >= day);
    const valid = rates.filter(at);
    const rate =
      (municipalityCode ? valid.find((r) => r.municipalityCode === municipalityCode) : undefined) ??
      valid.find((r) => r.municipalityCode === null) ??
      null;
    return taxRulesOf(rate, classifications.find(at) ?? null);
  };
}

/** As regras vigentes na competência. */
export async function taxRulesFor(
  tx: TenantTransactionClient,
  competence: string,
  municipalityCode: string | null,
  classCode: string | null,
): Promise<TaxRules> {
  return (await taxRuleBook(tx, municipalityCode, classCode))(competence);
}

function taxRulesOf(rate: FiscalTaxRate | null, classification: FiscalTaxClassification | null): TaxRules {
  return {
    rate: rate && {
      id: rate.id,
      cbs: rate.cbsRate.toFixed(2),
      ibsState: rate.ibsStateRate.toFixed(2),
      ibsMunicipal: rate.ibsMunicipalRate.toFixed(2),
      excludeIss: rate.excludeIss,
      excludePisCofins: rate.excludePisCofins,
      addsToNoteTotal: rate.addsToNoteTotal,
      legalBasis: rate.legalBasis,
    },
    classification: classification && {
      id: classification.id,
      cst: classification.cst,
      classCode: classification.classCode,
      cbs: classification.cbsReduction.toFixed(2),
      ibsState: classification.ibsStateReduction.toFixed(2),
      ibsMunicipal: classification.ibsMunicipalReduction.toFixed(2),
      nbsCodes: classification.nbsCodes,
      legalBasis: classification.legalBasis,
    },
  };
}

/** Os percentuais aproximados da Lei 12.741, com a fonte e a versão que a nota cita. */
export interface ApproximateRates {
  readonly federal: string;
  readonly state: string;
  readonly municipal: string;
  readonly source: string;
  readonly version: string | null;
}

/** Os digitados na configuração do CNPJ: valem quando não há tabela do IBPT vigente (`approximateRatesFor`). */
export function approximateRatesOf(settings: {
  approxTaxFederal: { toFixed(d: number): string } | null;
  approxTaxState: { toFixed(d: number): string } | null;
  approxTaxMunicipal: { toFixed(d: number): string } | null;
}): ApproximateRates | null {
  if (settings.approxTaxFederal === null) return null;
  return {
    federal: pct(settings.approxTaxFederal),
    state: pct(settings.approxTaxState),
    municipal: pct(settings.approxTaxMunicipal),
    source: 'tabela informada pelo administrador',
    version: null,
  };
}

/** Os tributos da nota na competência: ISS, IBS/CBS pelas regras vigentes (nulo sem regra) e os aproximados. */
export function noteTaxes(input: {
  readonly competence: string;
  readonly amountCents: bigint;
  readonly issRate: string;
  readonly issWithheld: boolean;
  readonly rules: TaxRules;
  readonly approximate: ApproximateRates | null;
}): FiscalNoteTaxes {
  const issCents = fiscalIssCents(input.amountCents, input.issRate);
  const { rate, classification } = input.rules;
  let ibsCbs: FiscalNoteTaxes['ibsCbs'] = null;
  if (rate && classification) {
    const r = computeIbsCbs({
      serviceCents: input.amountCents,
      unconditionalDiscountCents: 0n,
      issCents,
      // A v1 da DPS não informa PIS/COFINS (pergunta 4 do ADR-0049).
      pisCofinsCents: 0n,
      excludeIss: rate.excludeIss,
      excludePisCofins: rate.excludePisCofins,
      nominal: { cbs: rate.cbs, ibsState: rate.ibsState, ibsMunicipal: rate.ibsMunicipal },
      reduction: {
        cbs: classification.cbs,
        ibsState: classification.ibsState,
        ibsMunicipal: classification.ibsMunicipal,
      },
    });
    const part = (t: typeof r.cbs) => ({
      nominalRate: t.nominalRate,
      reduction: t.reduction,
      effectiveRate: t.effectiveRate,
      amount: centsToMoney(t.amountCents),
    });
    ibsCbs = {
      base: centsToMoney(r.baseCents),
      cbs: part(r.cbs),
      ibsState: part(r.ibsState),
      ibsMunicipal: part(r.ibsMunicipal),
      total: centsToMoney(r.totalCents),
      cst: classification.cst,
      classCode: classification.classCode,
      legalBasis: `${classification.legalBasis} | ${rate.legalBasis}`.slice(0, 1000),
    };
  }
  const approx = input.approximate;
  const approxCents = approx ? approximateTaxesCents(input.amountCents, approx) : null;
  return {
    competence: input.competence,
    iss: {
      base: centsToMoney(input.amountCents),
      rate: input.issRate,
      amount: centsToMoney(issCents),
      withheld: input.issWithheld,
    },
    ibsCbs,
    approximate:
      approx && approxCents
        ? {
            federalRate: approx.federal,
            stateRate: approx.state,
            municipalRate: approx.municipal,
            federal: centsToMoney(approxCents.federal),
            state: centsToMoney(approxCents.state),
            municipal: centsToMoney(approxCents.municipal),
            source: approx.source,
            version: approx.version,
          }
        : null,
  };
}

/** A descrição da nota (xDescServ e xInfComp) com o texto dos tributos aproximados nas informações complementares. */
export function describe(
  settings: FiscalDescriptionSettings,
  content: SaleContent,
  amountCents: bigint,
  approximate: ApproximateRates | null,
  maskPersonalData: boolean,
): FiscalDescriptionResult {
  return buildFiscalDescription({
    settings,
    entries: content.entries,
    expectedTotalCents: amountCents,
    additionalInfo: approximate ? approximateTaxesText(amountCents, approximate) : null,
    maskPersonalData,
  });
}

/** A competência da nota, no fuso da unidade: o dia em que a venda ficou paga (entrou na fila) ou o da dose aplicada. */
export const competenceOf = (timezone: string, at: Date): string => todayIn(timezone, at);
