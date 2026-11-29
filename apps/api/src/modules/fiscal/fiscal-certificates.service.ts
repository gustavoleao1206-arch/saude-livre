import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { FiscalCertificate, FiscalCertificateState, FiscalCertificateStatus } from '@sl/contracts';
import { FISCAL_CERTIFICATE_MAX_BYTES } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { FiscalCertificateCipher } from '../../core/crypto/fiscal-certificate.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { type A1Certificate, A1ParseError, parseA1 } from './a1-certificate.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const SELECT = {
  id: true,
  legalEntityId: true,
  status: true,
  cnpj: true,
  subjectName: true,
  issuerName: true,
  serialNumber: true,
  fingerprintSha256: true,
  notBefore: true,
  notAfter: true,
  uploadedAt: true,
  uploadedBy: true,
  endedAt: true,
  endedBy: true,
} as const satisfies Prisma.FiscalCertificateSelect;
type Row = Prisma.FiscalCertificateGetPayload<{ select: typeof SELECT }>;

/** O certificado aberto para o emissor: só em memória, nunca serializado. */
export interface OpenA1 extends A1Certificate {
  readonly certificateId: string;
  readonly pfx: Buffer;
  readonly password: string;
}

/**
 * Certificado A1 de cada CNPJ (ADR-0020, decisão F3). O envio confere o arquivo, a senha, a validade e o CNPJ, e
 * guarda arquivo e senha cifrados; um ativo por CNPJ (enviar outro encerra o anterior). A resposta e a auditoria
 * levam só metadados.
 */
@Injectable()
export class FiscalCertificatesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cipher: FiscalCertificateCipher,
  ) {}

  async state(legalEntityId: string): Promise<FiscalCertificateState> {
    return this.db.run(async (tx) => {
      await this.entity(tx, legalEntityId);
      const row = await tx.fiscalCertificate.findFirst({ where: { legalEntityId, status: 'active' }, select: SELECT });
      return { certificate: row ? await this.view(tx, row) : null };
    });
  }

  async upload(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: { pfxBase64: string; password: string },
  ): Promise<FiscalCertificateState> {
    return this.db.run(async (tx) => {
      // O CNPJ primeiro: de outra rede (ou inexistente) é sempre 404, qualquer que seja o arquivo.
      const entity = await this.entity(tx, legalEntityId);
      const pfx = Buffer.from(input.pfxBase64, 'base64');
      const a1 = this.parse(pfx, input.password);
      const now = this.clock.now();
      if (a1.notBefore > now || a1.notAfter <= now) throw new ProblemException('fiscal.certificate_expired');
      // Matriz e filial: a Sefin aceita o certificado de mesma raiz de CNPJ (RN da DPS, representação).
      if (a1.cnpj.slice(0, 8) !== entity.cnpj.slice(0, 8))
        throw new ProblemException('fiscal.certificate_cnpj_mismatch');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_certificate:${legalEntityId}`}))`;
      const previous = await tx.fiscalCertificate.findFirst({
        where: { legalEntityId, status: 'active' },
        select: { id: true },
      });
      if (previous) {
        await tx.fiscalCertificate.update({
          where: { id: previous.id },
          data: { status: 'replaced', endedAt: now, endedBy: auth.user.id },
        });
      }
      const id = randomUUID();
      const sealed = this.cipher.seal(
        { tenantId: auth.session.tenantId, legalEntityId, certificateId: id },
        pfx,
        input.password,
      );
      const row = await tx.fiscalCertificate.create({
        data: {
          tenantId: auth.session.tenantId,
          id,
          legalEntityId,
          cnpj: a1.cnpj,
          subjectName: a1.subjectName.slice(0, 500),
          issuerName: a1.issuerName.slice(0, 500),
          serialNumber: a1.serialNumber.slice(0, 100),
          fingerprintSha256: a1.fingerprint,
          notBefore: a1.notBefore,
          notAfter: a1.notAfter,
          pfxSealed: sealed.pfx,
          passwordSealed: sealed.password,
          uploadedAt: now,
          uploadedBy: auth.user.id,
        },
        select: SELECT,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.certificate_uploaded',
          entityType: 'fiscal_certificate',
          entityId: row.id,
          entityLabel: entity.corporateName,
          changes: {
            cnpj: a1.cnpj,
            serialNumber: row.serialNumber,
            fingerprint: a1.fingerprint,
            notAfter: a1.notAfter.toISOString(),
            replacedCertificateId: previous?.id ?? null,
          },
        },
        tx,
      );
      return { certificate: await this.view(tx, row) };
    });
  }

  async remove(auth: RequestAuth, client: ClientInfo, legalEntityId: string): Promise<FiscalCertificateState> {
    return this.db.run(async (tx) => {
      const entity = await this.entity(tx, legalEntityId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_certificate:${legalEntityId}`}))`;
      const current = await tx.fiscalCertificate.findFirst({
        where: { legalEntityId, status: 'active' },
        select: SELECT,
      });
      if (!current) throw new ProblemException('resource.not_found');
      await tx.fiscalCertificate.update({
        where: { id: current.id },
        data: { status: 'removed', endedAt: this.clock.now(), endedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.certificate_removed',
          entityType: 'fiscal_certificate',
          entityId: current.id,
          entityLabel: entity.corporateName,
          changes: { cnpj: current.cnpj, fingerprint: current.fingerprintSha256 },
        },
        tx,
      );
      return { certificate: null };
    });
  }

  /**
   * Abre o certificado ativo do CNPJ para o emissor nacional (C-21c). `null` sem certificado. Os segredos ficam só
   * na memória do chamador.
   */
  async openActive(tx: TenantTransactionClient, tenantId: string, legalEntityId: string): Promise<OpenA1 | null> {
    const row = await tx.fiscalCertificate.findFirst({
      where: { legalEntityId, status: 'active' },
      select: { id: true, pfxSealed: true, passwordSealed: true },
    });
    if (!row) return null;
    const { pfx, password } = this.cipher.open(
      { tenantId, legalEntityId, certificateId: row.id },
      { pfx: row.pfxSealed, password: row.passwordSealed },
    );
    return { ...parseA1(pfx, password), certificateId: row.id, pfx, password };
  }

  /** Lê o `.pfx`; recusas viram problemas da API (sem dizer se foi a senha ou o arquivo). */
  private parse(pfx: Buffer, password: string): A1Certificate {
    if (pfx.length === 0 || pfx.length > FISCAL_CERTIFICATE_MAX_BYTES)
      throw new ProblemException('fiscal.certificate_invalid');
    try {
      return parseA1(pfx, password);
    } catch (error) {
      if (error instanceof A1ParseError) {
        throw new ProblemException(
          error.reason === 'invalid' ? 'fiscal.certificate_invalid' : 'fiscal.certificate_without_cnpj',
        );
      }
      throw error;
    }
  }

  private async entity(tx: TenantTransactionClient, legalEntityId: string) {
    const entity = await tx.legalEntity.findUnique({
      where: { id: legalEntityId },
      select: { id: true, cnpj: true, corporateName: true },
    });
    if (!entity) throw new ProblemException('resource.not_found');
    return entity;
  }

  private async view(tx: TenantTransactionClient, row: Row): Promise<FiscalCertificate> {
    const ids = [row.uploadedBy, ...(row.endedBy ? [row.endedBy] : [])];
    const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = (id: string) => users.find((u) => u.id === id)?.name ?? '';
    return {
      id: row.id,
      legalEntityId: row.legalEntityId,
      status: row.status as FiscalCertificateStatus,
      cnpj: row.cnpj,
      subjectName: row.subjectName,
      issuerName: row.issuerName,
      serialNumber: row.serialNumber,
      fingerprint: row.fingerprintSha256,
      notBefore: row.notBefore.toISOString(),
      notAfter: row.notAfter.toISOString(),
      expiresInDays: Math.floor((row.notAfter.getTime() - this.clock.now().getTime()) / DAY_MS),
      uploaded: { at: row.uploadedAt.toISOString(), userId: row.uploadedBy, name: name(row.uploadedBy) },
      ended:
        row.endedAt && row.endedBy
          ? { at: row.endedAt.toISOString(), userId: row.endedBy, name: name(row.endedBy) }
          : null,
    };
  }
}
