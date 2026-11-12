import { randomBytes, randomUUIDv7 } from 'node:crypto';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

/** Hash argon2id sintético (formato PHC válido para o CHECK; não corresponde a senha nenhuma). */
export const FAKE_PASSWORD_HASH = '$argon2id$v=19$m=19456,t=2,p=1$ZmFrZXNhbHQ$ZmFrZWhhc2hmYWtlaGFzaA';

export interface TenantFixture {
  label: string;
  tenantId: string;
  legalEntityId: string;
  unitId: string;
  userId: string;
  email: string;
  /** Segundo usuário, sem MFA (alvo livre para inserções de teste). */
  user2Id: string;
  networkRoleId: string;
  unitRoleId: string;
  networkMembershipId: string;
  unitMembershipId: string;
  sessionId: string;
  sessionTokenHash: Buffer;
  trustedDeviceId: string;
  recoveryCodeId: string;
  auditEventId: string;
  idempotencyKeyId: string;
  /** M02: pessoa (sem identificador) e o responsável dela, com vínculo, termo e consentimento. */
  patientId: string;
  guardianPatientId: string;
  guardianLinkId: string;
  consentTermId: string;
  consentEventId: string;
}

const HOUR = 3_600_000;

/**
 * Cria um tenant com uma linha em CADA tabela de tenant, usando o cliente informado (em geral o
 * papel da aplicação, sl_app) dentro da transação de tenant. Requer o catálogo semeado.
 */
export async function createTenantFixture(client: PrismaClient, label: string): Promise<TenantFixture> {
  const suffix = randomBytes(4).toString('hex');
  const [generated] = await client.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
  const tenantId = generated!.id;
  const now = Date.now();
  const sessionTokenHash = randomBytes(32);

  return runInTenantTransaction(client, { tenantId }, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: `Rede ${label}`, slug: `rede-${label}-${suffix}` } });
    const legalEntity = await tx.legalEntity.create({
      data: { tenantId, cnpj: '11222333000181', corporateName: `Empresa ${label} Ltda` },
    });
    const unit = await tx.unit.create({
      data: {
        tenantId,
        legalEntityId: legalEntity.id,
        name: `Unidade ${label}`,
        code: `${label.toUpperCase()}-01`,
        city: 'Maceió',
        uf: 'AL',
        timezone: 'America/Maceio',
      },
    });
    const email = `usuario.${label}.${suffix}@exemplo.test`;
    const user = await tx.user.create({
      data: {
        tenantId,
        email,
        name: `Usuário ${label}`,
        passwordHash: FAKE_PASSWORD_HASH,
        mustChangePassword: false,
      },
    });
    const user2 = await tx.user.create({
      data: {
        tenantId,
        email: `segundo.${label}.${suffix}@exemplo.test`,
        name: `Segundo ${label}`,
        passwordHash: FAKE_PASSWORD_HASH,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: new Date(now + 72 * HOUR),
      },
    });
    const networkRole = await tx.role.create({ data: { tenantId, name: `Rede ${label}`, scope: 'network' } });
    const unitRole = await tx.role.create({ data: { tenantId, name: `Unidade ${label}`, scope: 'unit' } });
    await tx.rolePermission.createMany({
      data: [
        { tenantId, roleId: networkRole.id, permissionCode: 'admin.units.manage' },
        { tenantId, roleId: unitRole.id, permissionCode: 'dashboard.view' },
      ],
    });
    const networkMembership = await tx.membership.create({
      data: { tenantId, userId: user.id, roleId: networkRole.id, unitId: null },
    });
    const unitMembership = await tx.membership.create({
      data: { tenantId, userId: user.id, roleId: unitRole.id, unitId: unit.id },
    });
    const session = await tx.session.create({
      data: {
        tenantId,
        userId: user.id,
        tokenHash: sessionTokenHash,
        activeUnitId: unit.id,
        idleExpiresAt: new Date(now + 0.5 * HOUR),
        expiresAt: new Date(now + 12 * HOUR),
        ip: '177.12.34.56',
        userAgent: 'vitest',
      },
    });
    const trustedDevice = await tx.trustedDevice.create({
      data: { tenantId, userId: user.id, tokenHash: randomBytes(32), expiresAt: new Date(now + 24 * HOUR) },
    });
    await tx.mfaTotp.create({
      data: { tenantId, userId: user.id, secretCiphertext: randomBytes(48), confirmedAt: new Date(now) },
    });
    const recoveryCode = await tx.mfaRecoveryCode.create({
      data: { tenantId, userId: user.id, codeHash: randomBytes(32) },
    });
    const auditEvent = await tx.auditEvent.create({
      data: {
        tenantId,
        action: 'user.created',
        outcome: 'success',
        actorUserId: user.id,
        unitId: unit.id,
        unitName: unit.name,
        entityType: 'user',
        entityId: user2.id,
        entityLabel: `Segundo ${label}`,
        changes: { name: { after: `Segundo ${label}` } },
      },
    });
    const idempotencyKey = await tx.idempotencyKey.create({
      data: {
        tenantId,
        userId: user.id,
        key: `idem-${label}-${suffix}`,
        method: 'POST',
        path: '/api/v1/users',
        requestHash: randomBytes(32),
        statusCode: 201,
        expiresAt: new Date(now + 24 * HOUR),
      },
    });

    // M02: uma linha em cada tabela nova (dados sintéticos, sem identificador cifrado).
    const person = (fullName: string, key: string) => ({
      tenantId,
      id: randomUUIDv7(),
      fullName,
      nameKey: key,
      searchName: key,
      registeredUnitId: unit.id,
      createdBy: user.id,
      updatedBy: user.id,
    });
    const guardian = await tx.patient.create({
      data: { ...person(`Responsável ${label}`, `responsavel ${label}`), isPatient: false },
    });
    const patient = await tx.patient.create({
      data: {
        ...person(`Paciente ${label}`, `paciente ${label}`),
        cpfPending: true,
        birthDate: new Date('2024-01-10'),
      },
    });
    const guardianLink = await tx.patientGuardian.create({
      data: {
        tenantId,
        patientId: patient.id,
        guardianId: guardian.id,
        relationship: 'mother',
        isLegal: true,
        isFinancial: true,
        createdBy: user.id,
      },
    });
    const consentTerm = await tx.consentTerm.create({
      data: {
        tenantId,
        purpose: 'vaccination_reminders',
        version: 1,
        body: `Termo sintético de lembretes ${label}.`,
        createdBy: user.id,
      },
    });
    const consentEvent = await tx.consentEvent.create({
      data: {
        tenantId,
        patientId: patient.id,
        purpose: 'vaccination_reminders',
        channels: [],
        givenBy: 'guardian',
        givenByGuardianId: guardian.id,
        method: 'verbal_in_person',
        recordedBy: user.id,
        unitId: unit.id,
      },
    });
    await tx.patientRecentView.create({ data: { tenantId, userId: user.id, patientId: patient.id } });
    const hour = new Date(Math.floor(now / HOUR) * HOUR);
    await tx.usageCounter.create({
      data: { tenantId, userId: user.id, bucket: 'patient_search', windowStart: hour, count: 1 },
    });
    await tx.usageSubject.create({
      data: { tenantId, userId: user.id, bucket: 'patient_view', subjectId: patient.id },
    });

    return {
      label,
      tenantId,
      legalEntityId: legalEntity.id,
      unitId: unit.id,
      userId: user.id,
      email,
      user2Id: user2.id,
      networkRoleId: networkRole.id,
      unitRoleId: unitRole.id,
      networkMembershipId: networkMembership.id,
      unitMembershipId: unitMembership.id,
      sessionId: session.id,
      sessionTokenHash,
      trustedDeviceId: trustedDevice.id,
      recoveryCodeId: recoveryCode.id,
      auditEventId: auditEvent.id,
      idempotencyKeyId: idempotencyKey.id,
      patientId: patient.id,
      guardianPatientId: guardian.id,
      guardianLinkId: guardianLink.id,
      consentTermId: consentTerm.id,
      consentEventId: consentEvent.id,
    };
  });
}
