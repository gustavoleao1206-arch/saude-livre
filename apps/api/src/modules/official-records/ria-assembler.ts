import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  type ApplicationSite,
  type RiaClinicalContext,
  RiaClinicalContextSchema,
  type VaccineRoute,
} from '@sl/contracts';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { type Bytes, deriveSubkey, toBytes } from '../../core/crypto/secret-box.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { RiaContent } from './ria-bundle.js';
import type { RndsRecord } from './rnds-provider.js';

/** O que o montador recebe da fila. */
export interface RiaSource {
  readonly tenantId: string;
  readonly applicationId: string;
}

export type RiaLoaded = RndsRecord & {
  readonly unitId: string;
  readonly patientId: string;
  readonly reversed: boolean;
};

const HASH_INFO = 'sl:rnds-content:v1';

/**
 * Envio ao DATASUS (ADR-0066): lê uma aplicação e o que o RIA-R precisa (o CPF ou o CNS de quem recebeu a dose, o CNES da
 * unidade que aplicou, o CNS do aplicador, os códigos, o lote), sempre com os cadastros de agora. Os identificadores saem
 * decifrados só em memória; nada vai para log nem para a fila.
 */
@Injectable()
export class RiaAssembler {
  private readonly hashKey: Buffer;

  constructor(
    private readonly db: TenantDb,
    private readonly pii: PiiCipher,
    @Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>,
  ) {
    this.hashKey = deriveSubkey(env.DATA_ENCRYPTION_KEY, HASH_INFO);
  }

  /** Impressão digital do conteúdo: diz se algo mudou, sem guardar o que era. */
  hashOf(content: RiaContent): Bytes {
    const ordered = Object.entries(content).sort(([a], [b]) => (a < b ? -1 : 1));
    return toBytes(createHmac('sha256', this.hashKey).update(JSON.stringify(ordered)).digest());
  }

  load(source: RiaSource, context?: RiaClinicalContext): Promise<RiaLoaded> {
    return this.db.runAs({ tenantId: source.tenantId, userId: null }, (tx) => this.read(tx, source, context));
  }

  /** `context` substitui o gravado (a prévia da retificação). */
  async read(tx: TenantTransactionClient, source: RiaSource, context?: RiaClinicalContext): Promise<RiaLoaded> {
    const { tenantId, applicationId } = source;
    const a = await tx.vaccineApplication.findUniqueOrThrow({
      where: { id: applicationId },
      select: {
        unitId: true,
        patientPersonId: true,
        vaccineId: true,
        productId: true,
        lotId: true,
        dose: true,
        route: true,
        site: true,
        appliedAt: true,
        createdAt: true,
        reversedAt: true,
        appliedBy: true,
        vaccinatorCnsCiphertext: true,
      },
    });
    const patient = await tx.patient.findUniqueOrThrow({
      where: { id: a.patientPersonId },
      select: { id: true, cpfCiphertext: true, cnsCiphertext: true },
    });
    const unit = await tx.unit.findUniqueOrThrow({ where: { id: a.unitId }, select: { cnes: true, timezone: true } });
    const vaccine = await tx.vaccine.findUniqueOrThrow({ where: { id: a.vaccineId }, select: { sipniCode: true } });
    const product = await tx.vaccineProduct.findUniqueOrThrow({
      where: { id: a.productId },
      select: { sipniCode: true, rndsManufacturerCode: true },
    });
    const lot = await tx.stockLot.findUniqueOrThrow({
      where: { id: a.lotId },
      select: { lotNumber: true, expiresOn: true },
    });
    // O registro profissional em vigor de quem aplicou; a cópia da aplicação vale quando ele está sem CNS.
    const registry = await tx.professionalRegistry.findFirst({
      where: { userId: a.appliedBy },
      select: { cnsCiphertext: true },
    });
    const professional = registry?.cnsCiphertext ?? a.vaccinatorCnsCiphertext;
    const rows = await tx.rndsOutbox.findMany({
      where: { applicationId, kind: { in: ['register', 'replace'] } },
      select: { kind: true, contextSealed: true, decidedAt: true },
    });
    const replace = rows.find((r) => r.kind === 'replace');
    const owner = { tenantId, patientId: patient.id };
    return {
      localId: applicationId,
      unitId: a.unitId,
      patientId: patient.id,
      reversed: a.reversedAt !== null,
      // Na retificação, a hora do registro é a da decisão: é quando este documento foi feito.
      recordedAt: replace?.decidedAt ?? a.createdAt,
      timezone: unit.timezone,
      context:
        context ??
        this.openContext(owner, applicationId, replace?.contextSealed) ??
        this.openContext(owner, applicationId, rows.find((r) => r.kind === 'register')?.contextSealed),
      patient: {
        cpf: patient.cpfCiphertext ? this.pii.open(owner, 'cpf', patient.cpfCiphertext) : null,
        cns: patient.cnsCiphertext ? this.pii.open(owner, 'cns', patient.cnsCiphertext) : null,
      },
      cnes: unit.cnes,
      professionalCns: professional
        ? this.pii.openProfessionalCns({ tenantId, userId: a.appliedBy }, professional)
        : null,
      // A apresentação tem o próprio código quando difere do da vacina (hepatite A infantil ou adulto e afins).
      sipniCode: product.sipniCode ?? vaccine.sipniCode,
      manufacturerCode: product.rndsManufacturerCode,
      lotNumber: lot.lotNumber,
      lotExpiresOn: lot.expiresOn.toISOString().slice(0, 10),
      appliedAt: a.appliedAt,
      dose: a.dose as ApplicationDose,
      route: a.route as VaccineRoute,
      site: a.site as ApplicationSite,
    };
  }

  /** O que a RNDS tem hoje de uma aplicação, pela última versão aceita dela. */
  async accepted(
    tx: TenantTransactionClient,
    source: RiaSource & { readonly patientId: string },
  ): Promise<RiaContent | null> {
    const version = await tx.rndsVersion.findFirst({
      where: { applicationId: source.applicationId },
      orderBy: { number: 'desc' },
      select: { documentSealed: true },
    });
    if (!version?.documentSealed) return null;
    const owner = { tenantId: source.tenantId, patientId: source.patientId };
    const data = JSON.parse(this.pii.openNote(owner, 'application_note', version.documentSealed)) as {
      applicationId?: string;
      content?: RiaContent;
    };
    return data.applicationId === source.applicationId ? (data.content ?? null) : null;
  }

  /** O contexto cifrado só vale para a aplicação dele. */
  private openContext(
    owner: { tenantId: string; patientId: string },
    applicationId: string,
    sealed: Uint8Array | null | undefined,
  ): RiaClinicalContext | null {
    if (!sealed) return null;
    const data = JSON.parse(this.pii.openNote(owner, 'application_note', sealed)) as { applicationId?: string };
    const parsed = RiaClinicalContextSchema.safeParse(data);
    return data.applicationId === applicationId && parsed.success ? parsed.data : null;
  }
}
