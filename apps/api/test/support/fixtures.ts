import { randomBytes, randomUUIDv7 } from 'node:crypto';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { fakeInvoiceKey, postStock } from './stock.js';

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
  /** M03/M04: catálogo, fornecedor, pedido, lote com saldo (entrada, saldo inicial e bloqueio), etc. */
  vaccineId: string;
  productId: string;
  supplierId: string;
  purchaseOrderId: string;
  lotId: string;
  recallId: string;
  receiptId: string;
  stockRequestId: string;
  stockBlockId: string;
  inventoryId: string;
  coldEquipmentId: string;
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

    // M03/M04: uma linha em cada tabela nova. Saldo e razão pela stock_post, como na API (ADR-0010):
    // entrada de 1 dose (recebimento bonificado), saldo inicial de 10 e bloqueio manual de 2.
    const vaccine = await tx.vaccine.create({
      data: {
        tenantId,
        name: `Vacina ${label}`,
        nameKey: `vacina ${label}`,
        route: 'intramuscular',
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    const product = await tx.vaccineProduct.create({
      data: {
        tenantId,
        vaccineId: vaccine.id,
        manufacturer: 'Fabricante Sintético',
        tradeName: `Produto ${label}`,
        anvisaRegistration: '1234567890123',
        dosesPerVial: 1,
        vialsPerPack: 10,
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    const supplier = await tx.supplier.create({
      data: {
        tenantId,
        cnpj: '11444777000161',
        corporateName: `Distribuidora ${label} Ltda`,
        licenseValidUntil: new Date('2099-12-31'),
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    await tx.purchaseApprovalLimit.create({ data: { tenantId, roleId: networkRole.id, updatedBy: user.id } });
    const order = await tx.purchaseOrder.create({
      data: {
        tenantId,
        number: 1,
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        supplierId: supplier.id,
        total: '100.00',
        createdBy: user.id,
      },
    });
    await tx.purchaseOrderItem.create({
      data: {
        tenantId,
        orderId: order.id,
        productId: product.id,
        packs: 1,
        packPrice: '100.0000',
        dosesPerPack: 10,
        doses: 10,
        lineTotal: '100.00',
      },
    });
    const lot = await tx.stockLot.create({
      data: {
        tenantId,
        productId: product.id,
        lotNumber: `L${label.toUpperCase().replace(/[^0-9A-Z]/g, '')}1`,
        expiresOn: new Date('2099-06-30'),
        createdBy: user.id,
      },
    });
    const recall = await tx.stockRecall.create({
      data: {
        tenantId,
        vaccineId: vaccine.id,
        lotNumber: 'RECALL1',
        reason: 'Recolhimento sintético',
        createdBy: user.id,
      },
    });
    const equipment = await tx.coldEquipment.create({
      data: {
        tenantId,
        unitId: unit.id,
        name: `Câmara ${label}`,
        kind: 'refrigerator',
        minC: 2,
        maxC: 8,
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    await tx.temperatureReading.create({
      data: {
        tenantId,
        equipmentId: equipment.id,
        unitId: unit.id,
        currentC: 5,
        rangeMinC: 2,
        rangeMaxC: 8,
        outOfRange: false,
        measuredAt: new Date(now - HOUR),
        recordedBy: user.id,
      },
    });
    const receipt = await tx.stockReceipt.create({
      data: {
        tenantId,
        unitId: unit.id,
        supplierId: supplier.id,
        invoiceKey: fakeInvoiceKey(1),
        invoiceNumber: 1,
        invoiceSeries: 1,
        issuedOn: new Date('2026-11-10'),
        issuerCnpj: '11444777000161',
        recipientCnpj: '11222333000181',
        invoiceTotal: '0.00',
        arrivalTemperatureC: 5,
        arrivalOutOfRange: false,
        storageEquipmentId: equipment.id,
        receivedBy: user.id,
      },
    });
    const receiptItem = await tx.stockReceiptItem.create({
      data: {
        tenantId,
        receiptId: receipt.id,
        productId: product.id,
        commercialUnit: 'dose',
        quantity: 1,
        dosesPerUnit: 1,
        doses: 1,
        isBonus: true,
        productValue: '0.00',
        acquisitionCost: '0.00',
        unitCostPerDose: '0.0000',
      },
    });
    const itemLot = await tx.stockReceiptItemLot.create({
      data: { tenantId, receiptItemId: receiptItem.id, lotId: lot.id, doses: 1 },
    });
    await tx.stockReceiptRefusal.create({
      data: {
        tenantId,
        receiptId: receipt.id,
        productId: product.id,
        commercialUnit: 'dose',
        quantity: 1,
        reason: 'damaged',
      },
    });
    await postStock(tx, {
      unitId: unit.id,
      lotId: lot.id,
      kind: 'entry',
      onHand: 1,
      receiptId: receipt.id,
      receiptItemLotId: itemLot.id,
      recordedBy: user.id,
    });
    const request = await tx.stockRequest.create({
      data: { tenantId, kind: 'opening', unitId: unit.id, reason: 'Saldo inicial sintético', requestedBy: user.id },
    });
    await postStock(tx, {
      unitId: unit.id,
      lotId: lot.id,
      kind: 'opening',
      onHand: 10,
      requestId: request.id,
      recordedBy: user.id,
    });
    const block = await tx.stockBlock.create({
      data: {
        tenantId,
        scope: 'unit',
        unitId: unit.id,
        lotId: lot.id,
        origin: 'manual',
        reason: 'Bloqueio sintético',
        dosesInitial: 2,
        createdBy: user.id,
      },
    });
    await postStock(tx, {
      unitId: unit.id,
      lotId: lot.id,
      kind: 'block',
      blocked: 2,
      blockId: block.id,
      recordedBy: user.id,
    });
    const inventory = await tx.stockInventory.create({ data: { tenantId, unitId: unit.id, openedBy: user.id } });
    await tx.stockInventoryCount.create({
      data: {
        tenantId,
        inventoryId: inventory.id,
        lotId: lot.id,
        countedDoses: 11,
        expectedDoses: 11,
        countedBy: user.id,
      },
    });
    await tx.stockMinimum.create({
      data: { tenantId, unitId: unit.id, vaccineId: vaccine.id, minDoses: 5, updatedBy: user.id },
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
      vaccineId: vaccine.id,
      productId: product.id,
      supplierId: supplier.id,
      purchaseOrderId: order.id,
      lotId: lot.id,
      recallId: recall.id,
      receiptId: receipt.id,
      stockRequestId: request.id,
      stockBlockId: block.id,
      inventoryId: inventory.id,
      coldEquipmentId: equipment.id,
    };
  });
}
