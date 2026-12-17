import { RiaClinicalContextSchema, type RiaClinicalContext } from '@sl/contracts';
import { Injectable } from '@nestjs/common';
import type { ApplicationDose, ApplicationSite, VaccineRoute } from '@sl/contracts';
import { PiiCipher } from '../../core/crypto/pii.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { RiaRecord } from './ria-bundle.js';

/** O que o montador recebe da fila. */
export interface RiaSource {
  readonly tenantId: string;
  readonly applicationId: string;
}

/**
 * Envio à RNDS, F2 (`.ai/architecture/M08-datasus.md`): lê uma aplicação e o que o RIA-R precisa (o CPF ou o CNS da
 * pessoa, o CNES da unidade, o CNS do vacinador copiado na aplicação, os códigos do SI-PNI e do fabricante, o lote)
 * numa transação da rede, sem usuário (como a fila). Os identificadores saem decifrados só em memória, para o
 * documento; nada vai para log nem para a fila.
 */
@Injectable()
export class RiaAssembler {
  constructor(
    private readonly db: TenantDb,
    private readonly pii: PiiCipher,
  ) {}

  load(source: RiaSource): Promise<
    Omit<RiaRecord, 'requesterId' | 'generatedAt'> & {
      unitId: string;
      reversed: boolean;
      original: { environment: string | null; externalId: string | null } | null;
    }
  > {
    const { tenantId } = source;
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      const a = await tx.vaccineApplication.findUniqueOrThrow({
        where: { id: source.applicationId },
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
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: a.unitId }, select: { cnes: true } });
      const vaccine = await tx.vaccine.findUniqueOrThrow({ where: { id: a.vaccineId }, select: { sipniCode: true } });
      const product = await tx.vaccineProduct.findUniqueOrThrow({
        where: { id: a.productId },
        select: { sipniCode: true, rndsManufacturerCode: true },
      });
      const lot = await tx.stockLot.findUniqueOrThrow({
        where: { id: a.lotId },
        select: { lotNumber: true, expiresOn: true },
      });
      const original = await tx.rndsOutbox.findFirst({
        where: { applicationId: source.applicationId, kind: 'register' },
        select: { contextSealed: true, environment: true, externalId: true },
      });
      const owner = { tenantId, patientId: patient.id };
      let context: RiaClinicalContext | null = null;
      if (original?.contextSealed) {
        const data = JSON.parse(this.pii.openNote(owner, 'application_note', original.contextSealed)) as {
          applicationId?: string;
        };
        if (data.applicationId === source.applicationId) context = RiaClinicalContextSchema.parse(data);
      }
      return {
        localId: source.applicationId,
        unitId: a.unitId,
        reversed: a.reversedAt !== null,
        original: original ? { environment: original.environment, externalId: original.externalId } : null,
        recordedAt: a.createdAt,
        context,
        patient: {
          cpf: patient.cpfCiphertext ? this.pii.open(owner, 'cpf', patient.cpfCiphertext) : null,
          cns: patient.cnsCiphertext ? this.pii.open(owner, 'cns', patient.cnsCiphertext) : null,
        },
        cnes: unit.cnes,
        professionalCns: a.vaccinatorCnsCiphertext
          ? this.pii.openProfessionalCns({ tenantId, userId: a.appliedBy }, a.vaccinatorCnsCiphertext)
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
    });
  }
}
