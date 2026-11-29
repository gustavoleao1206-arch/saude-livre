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

  load(source: RiaSource): Promise<Omit<RiaRecord, 'requesterId' | 'generatedAt' | 'cancels'>> {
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
          appliedBy: true,
          vaccinatorCnsCiphertext: true,
        },
      });
      const [patient, unit, vaccine, product, lot] = await Promise.all([
        tx.patient.findUniqueOrThrow({
          where: { id: a.patientPersonId },
          select: { id: true, cpfCiphertext: true, cnsCiphertext: true },
        }),
        tx.unit.findUniqueOrThrow({ where: { id: a.unitId }, select: { cnes: true } }),
        tx.vaccine.findUniqueOrThrow({ where: { id: a.vaccineId }, select: { sipniCode: true } }),
        tx.vaccineProduct.findUniqueOrThrow({
          where: { id: a.productId },
          select: { sipniCode: true, rndsManufacturerCode: true },
        }),
        tx.stockLot.findUniqueOrThrow({ where: { id: a.lotId }, select: { lotNumber: true, expiresOn: true } }),
      ]);
      const owner = { tenantId, patientId: patient.id };
      return {
        localId: source.applicationId,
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
