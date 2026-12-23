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
  /** ADR-0045 etapa 3: cotação aberta com um item, a proposta do fornecedor e o preço; outra cotação aberta, vazia. */
  quoteId: string;
  quoteItemId: string;
  emptyQuoteId: string;
  /**
   * M05/M06 (Etapa 4a): contas (banco, caixa, cofre), saldo inicial do cofre, sessão de caixa aberta,
   * venda confirmada (R$ 150: R$ 100 em dinheiro e R$ 50 no cartão) com direito de dose, pedido e
   * devolução pendentes, despesa do caixa e sangria a receber no cofre. Saldos e razão pela
   * finance_post, como na API (ADR-0011).
   */
  bankAccountId: string;
  registerAccountId: string;
  safeAccountId: string;
  expenseCategoryId: string;
  /** (0.16.0) Categoria de receita, a despesa do caixa e a receita extra (com o pedido de estorno da despesa). */
  incomeCategoryId: string;
  cashExpenseId: string;
  cashIncomeId: string;
  acquirerId: string;
  saleServiceId: string;
  cashSessionId: string;
  saleId: string;
  saleItemId: string;
  cashPaymentId: string;
  cardPaymentId: string;
  saleRequestId: string;
  financeTitleId: string;
  /** ADR-0071: a conta a pagar do boleto, a conferência aberta e o vínculo. */
  payableTitleId: string;
  boletoDraftId: string;
  titleOperationId: string;
  /** Etapa 4b: empresa cliente e contrato em RASCUNHO com um preço (vacina). */
  companyId: string;
  contractId: string;
  /** Etapa 4b, parte 4: baixa parcial (R$ 10) do recebível de cartão na conta bancária; título manual em aberto. */
  settlementBatchId: string;
  settlementId: string;
  manualTitleId: string;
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
    await tx.stockReceiptDraft.create({
      data: {
        tenantId,
        unitId: unit.id,
        invoiceKey: fakeInvoiceKey(9),
        invoiceNumber: 9,
        itemCount: 1,
        pendingCount: 1,
        fromXml: true,
        form: {},
        createdBy: user.id,
        updatedBy: user.id,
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
    // ADR-0045 etapa 2: o código do produto no fornecedor, vinculado no recebimento.
    await tx.stockSupplierCode.create({
      data: {
        tenantId,
        supplierId: supplier.id,
        code: 'COD-1',
        productId: product.id,
        commercialUnit: 'dose',
        confirmedBy: user.id,
        lastReceiptId: receipt.id,
      },
    });
    // ADR-0045 etapa 3: a cotação (aberta) com a proposta do fornecedor, uma vazia e os parâmetros de rentabilidade.
    const quote = await tx.purchaseQuote.create({
      data: { tenantId, number: 1, unitId: unit.id, legalEntityId: legalEntity.id, createdBy: user.id },
    });
    const quoteItem = await tx.purchaseQuoteItem.create({
      data: { tenantId, quoteId: quote.id, position: 1, productId: product.id, packs: 1, dosesPerPack: 1 },
    });
    await tx.purchaseQuoteSupplier.create({
      data: {
        tenantId,
        quoteId: quote.id,
        supplierId: supplier.id,
        status: 'responded',
        respondedAt: new Date(),
        respondedBy: user.id,
      },
    });
    await tx.purchaseQuotePrice.create({
      data: { tenantId, quoteId: quote.id, supplierId: supplier.id, itemId: quoteItem.id, packPrice: '10.0000' },
    });
    const emptyQuote = await tx.purchaseQuote.create({
      data: { tenantId, number: 2, unitId: unit.id, legalEntityId: legalEntity.id, createdBy: user.id },
    });
    await tx.stockMarginSettings.create({
      data: { tenantId, legalEntityId: legalEntity.id, taxPct: '10.00', updatedBy: user.id },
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

    // M05/M06 (Etapa 4a): uma linha em cada tabela nova; saldo e razão pela finance_post (ADR-0011).
    const post = async (kind: string, refId: string, by: string) => {
      await tx.$queryRaw`SELECT finance_post(${kind}, ${refId}::uuid, ${by}::uuid)`;
    };
    const bank = await tx.financeAccount.create({
      data: {
        tenantId,
        legalEntityId: legalEntity.id,
        kind: 'bank',
        name: `Banco ${label}`,
        nameKey: `banco ${label}`,
        bankCode: '001',
        branch: '1234',
        accountNumber: '12345-6',
        createdBy: user.id,
      },
    });
    const register = await tx.financeAccount.create({
      data: {
        tenantId,
        legalEntityId: legalEntity.id,
        unitId: unit.id,
        kind: 'cash_register',
        name: 'Caixa 1',
        nameKey: 'caixa 1',
        createdBy: user.id,
      },
    });
    const safe = await tx.financeAccount.create({
      data: {
        tenantId,
        legalEntityId: legalEntity.id,
        unitId: unit.id,
        kind: 'safe',
        name: 'Cofre',
        nameKey: 'cofre',
        createdBy: user.id,
      },
    });
    await tx.financeUnitSettings.create({ data: { tenantId, unitId: unit.id, receivingAccountId: bank.id } });
    const opening = await tx.financeOpening.create({
      data: { tenantId, accountId: safe.id, amount: '50.00', requestedBy: user.id },
    });
    await tx.financeOpening.update({
      where: { id: opening.id },
      data: { status: 'approved', decidedAt: new Date(), decidedBy: user2.id },
    });
    await post('opening', opening.id, user2.id);
    const expenseCategory = await tx.financeCategory.create({
      data: { tenantId, direction: 'expense', name: 'Despesas sintéticas', nameKey: 'despesas sinteticas' },
    });
    const acquirer = await tx.cardAcquirer.create({
      data: { tenantId, name: `Adquirente ${label}`, nameKey: `adquirente ${label}`, settlementAccountId: bank.id },
    });
    await tx.cardFeeRule.create({
      data: {
        tenantId,
        acquirerId: acquirer.id,
        mode: 'debit',
        installmentsFrom: 1,
        installmentsTo: 1,
        feePercent: '2.50',
        firstSettlementDays: 1,
        intervalDays: 0,
        validFrom: new Date(),
        createdBy: user.id,
      },
    });
    const saleService = await tx.saleService.create({
      data: { tenantId, name: 'Taxa domiciliar', nameKey: 'taxa domiciliar', createdBy: user.id, updatedBy: user.id },
    });
    await tx.salePrice.create({
      data: {
        tenantId,
        itemKind: 'vaccine',
        vaccineId: vaccine.id,
        price: '150.00',
        validFrom: new Date(),
        createdBy: user.id,
      },
    });
    await tx.saleDiscountLimit.create({ data: { tenantId, roleId: unitRole.id, maxPercent: '5.00' } });
    const [today] = await tx.$queryRaw<{ d: Date }[]>`
      SELECT (now() AT TIME ZONE u.timezone)::date AS d FROM units u WHERE u.id = ${unit.id}::uuid`;
    const cashSession = await tx.cashSession.create({
      data: {
        tenantId,
        accountId: register.id,
        unitId: unit.id,
        operatorId: user.id,
        businessDate: today!.d,
        status: 'open',
        openingCounted: '0.00',
        openingExpected: '0.00',
      },
    });
    const sale = await tx.sale.create({
      data: {
        tenantId,
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        number: 1,
        payerPersonId: patient.id,
        status: 'confirmed',
        grossTotal: '150.00',
        total: '150.00',
        authorIds: [user.id],
        createdBy: user.id,
        confirmedAt: new Date(),
        confirmedBy: user.id,
      },
    });
    const saleItem = await tx.saleItem.create({
      data: {
        tenantId,
        saleId: sale.id,
        position: 1,
        itemKind: 'vaccine',
        vaccineId: vaccine.id,
        beneficiaryPersonId: patient.id,
        quantity: 1,
        intent: 'immediate',
        listPrice: '150.00',
        total: '150.00',
      },
    });
    await tx.doseEntitlement.create({
      data: {
        tenantId,
        saleId: sale.id,
        saleItemId: saleItem.id,
        vaccineId: vaccine.id,
        beneficiaryPersonId: patient.id,
        doseIndex: 1,
        intent: 'immediate',
        soldUnitId: unit.id,
      },
    });
    const cashPayment = await tx.salePayment.create({
      data: {
        tenantId,
        saleId: sale.id,
        unitId: unit.id,
        sessionId: cashSession.id,
        businessDate: today!.d,
        method: 'cash',
        amount: '100.00',
        tendered: '100.00',
        changeAmount: '0.00',
        receiptNumber: 1,
        receivedBy: user.id,
      },
    });
    await post('sale_payment', cashPayment.id, user.id);
    const cardPayment = await tx.salePayment.create({
      data: {
        tenantId,
        saleId: sale.id,
        unitId: unit.id,
        sessionId: cashSession.id,
        businessDate: today!.d,
        method: 'debit_card',
        cardMode: 'debit',
        amount: '50.00',
        acquirerId: acquirer.id,
        cardBrand: 'visa',
        installments: 1,
        nsu: `NSU${label.toUpperCase()}1`,
        receiptNumber: 2,
        receivedBy: user.id,
      },
    });
    const financeTitle = await tx.financeTitle.create({
      data: {
        tenantId,
        direction: 'receivable',
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        origin: 'card',
        saleId: sale.id,
        paymentId: cardPayment.id,
        counterpartyKind: 'acquirer',
        acquirerId: acquirer.id,
        counterpartyName: acquirer.name,
        description: 'Venda 1 — cartão de débito',
        expectedAccountId: bank.id,
        issuedOn: today!.d,
        dueOn: today!.d,
        amount: '50.00',
        feeAmount: '1.25',
        netAmount: '48.75',
        status: 'open',
        createdBy: user.id,
      },
    });
    const saleRequest = await tx.saleRequest.create({
      data: {
        tenantId,
        saleId: sale.id,
        unitId: unit.id,
        kind: 'cancellation',
        saleVersion: 1,
        newTotal: '140.00',
        refundTotal: '10.00',
        reason: 'Pedido sintético',
        requestedBy: user.id,
        // Aprovado por outra pessoa: o banco só aceita devolução de cancelamento aprovado (revisão da 4a).
        status: 'approved',
        decidedAt: new Date(),
        decidedBy: user2.id,
      },
    });
    await tx.saleRefund.create({
      data: {
        tenantId,
        saleId: sale.id,
        unitId: unit.id,
        paymentId: cardPayment.id,
        requestId: saleRequest.id,
        method: 'card_reversal',
        amount: '10.00',
        createdBy: user.id,
      },
    });
    const expense = await tx.cashExpense.create({
      data: {
        tenantId,
        sessionId: cashSession.id,
        unitId: unit.id,
        amount: '5.00',
        categoryId: expenseCategory.id,
        description: 'Despesa sintética',
        documentNumber: '1',
        recordedBy: user.id,
      },
    });
    await post('cash_expense', expense.id, user.id);
    // 0.16.0: receita extra do caixa e o pedido de estorno da despesa, pendente.
    const incomeCategory = await tx.financeCategory.create({
      data: { tenantId, direction: 'income', name: 'Receitas sintéticas', nameKey: 'receitas sinteticas' },
    });
    const income = await tx.cashIncome.create({
      data: {
        tenantId,
        sessionId: cashSession.id,
        unitId: unit.id,
        amount: '7.00',
        categoryId: incomeCategory.id,
        description: 'Receita sintética',
        documentNumber: '1',
        recordedBy: user.id,
      },
    });
    await post('cash_income', income.id, user.id);
    await tx.cashReversalRequest.create({
      data: {
        tenantId,
        sessionId: cashSession.id,
        unitId: unit.id,
        target: 'expense',
        expenseId: expense.id,
        reason: 'Estorno sintético',
        requestedBy: user.id,
      },
    });
    // 0.16.1: a despesa fixa mensal em rascunho.
    await tx.financeRecurringPayable.create({
      data: {
        tenantId,
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        counterpartyKind: 'other',
        counterpartyName: 'Imobiliária sintética',
        categoryId: expenseCategory.id,
        description: 'Aluguel sintético',
        amount: '1000.00',
        firstDueOn: new Date('2026-12-10T00:00:00Z'),
        createdBy: user.id,
      },
    });
    const withdrawal = await tx.financeTransfer.create({
      data: {
        tenantId,
        kind: 'cash_withdrawal',
        fromAccountId: register.id,
        toAccountId: safe.id,
        unitId: unit.id,
        amount: '20.00',
        status: 'pending_receipt',
        sessionId: cashSession.id,
        recordedBy: user.id,
      },
    });
    await post('transfer_dispatch', withdrawal.id, user.id);
    // Etapa 4b: empresa e contrato em rascunho (os preços só mudam no rascunho).
    const company = await tx.clientCompany.create({
      data: {
        tenantId,
        cnpj: '11222333000181',
        corporateName: `Empresa ${label} Ltda`,
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    const contract = await tx.companyContract.create({
      data: {
        tenantId,
        number: 1,
        companyId: company.id,
        unitId: unit.id,
        startsOn: new Date('2026-01-01T00:00:00Z'),
        paymentTermDays: 30,
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    await tx.companyContractPrice.create({
      data: {
        tenantId,
        contractId: contract.id,
        itemKind: 'vaccine',
        vaccineId: vaccine.id,
        price: '120.00',
        createdBy: user.id,
      },
    });

    // Etapa 4b, parte 4: baixa parcial do recebível de cartão (lote, linha e o movimento pela finance_post).
    const batch = await tx.financeSettlementBatch.create({
      data: {
        tenantId,
        direction: 'receivable',
        accountId: bank.id,
        legalEntityId: legalEntity.id,
        settledOn: today!.d,
        amount: '10.00',
        recordedBy: user.id,
      },
    });
    const settlement = await tx.financeSettlement.create({
      data: {
        tenantId,
        batchId: batch.id,
        titleId: financeTitle.id,
        principal: '10.00',
        amount: '10.00',
        recordedBy: user.id,
      },
    });
    await post('settlement', batch.id, user.id);
    const manualTitle = await tx.financeTitle.create({
      data: {
        tenantId,
        direction: 'receivable',
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        origin: 'manual',
        counterpartyKind: 'other',
        counterpartyName: 'Cliente sintético',
        description: 'Lançamento manual sintético',
        issuedOn: today!.d,
        dueOn: today!.d,
        amount: '30.00',
        status: 'open',
        createdBy: user.id,
      },
    });
    // ADR-0064: o arquivo original da conta.
    await tx.financeTitleAttachment.create({
      data: {
        tenantId,
        titleId: manualTitle.id,
        unitId: unit.id,
        fileName: 'conta.pdf',
        contentType: 'application/pdf',
        sizeBytes: 4,
        sha256: '0'.repeat(64),
        data: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        createdBy: user.id,
      },
    });
    // ADR-0071: a conta a pagar com um boleto já trocado, o vínculo dela e uma conferência aberta com arquivo.
    const payableTitle = await tx.financeTitle.create({
      data: {
        tenantId,
        direction: 'payable',
        unitId: unit.id,
        legalEntityId: legalEntity.id,
        origin: 'manual',
        counterpartyKind: 'other',
        counterpartyName: 'Fornecedor sintético',
        description: 'Conta com boleto sintética',
        issuedOn: today!.d,
        dueOn: today!.d,
        amount: '40.00',
        status: 'open',
        createdBy: user.id,
      },
    });
    const boletoDraft = await tx.financeBoletoDraft.create({
      data: {
        tenantId,
        unitId: unit.id,
        targetTitleId: payableTitle.id,
        payload: {},
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    await tx.financeBoletoDraftFile.create({
      data: {
        tenantId,
        draftId: boletoDraft.id,
        fileName: 'boletos.pdf',
        contentType: 'application/pdf',
        sizeBytes: 4,
        sha256: '0'.repeat(64),
        pages: 1,
        pagesRead: 0,
        data: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        createdBy: user.id,
      },
    });
    const titleOperation = await tx.financeTitleOperation.create({
      data: {
        tenantId,
        unitId: unit.id,
        titleId: payableTitle.id,
        draftId: boletoDraft.id,
        kind: 'link',
        identification: 'person',
        boletos: 1,
        before: [],
        after: [],
        amountBefore: '40.00',
        amountAfter: '40.00',
        openBefore: '40.00',
        openAfter: '40.00',
        createdBy: user.id,
      },
    });
    const boleto = await tx.financeBoleto.create({
      data: {
        tenantId,
        unitId: unit.id,
        titleId: payableTitle.id,
        operationId: titleOperation.id,
        openAmount: false,
        amount: '40.00',
        principal: '40.00',
        dueOn: today!.d,
        source: 'manual',
        identification: 'person',
        createdBy: user.id,
      },
    });
    await tx.financeBoleto.update({
      where: { id: boleto.id },
      data: { status: 'replaced', endedAt: new Date(), endedBy: user.id, endReason: 'Trocado no teste' },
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
      quoteId: quote.id,
      quoteItemId: quoteItem.id,
      emptyQuoteId: emptyQuote.id,
      lotId: lot.id,
      recallId: recall.id,
      receiptId: receipt.id,
      stockRequestId: request.id,
      stockBlockId: block.id,
      inventoryId: inventory.id,
      coldEquipmentId: equipment.id,
      bankAccountId: bank.id,
      registerAccountId: register.id,
      safeAccountId: safe.id,
      expenseCategoryId: expenseCategory.id,
      incomeCategoryId: incomeCategory.id,
      cashExpenseId: expense.id,
      cashIncomeId: income.id,
      acquirerId: acquirer.id,
      saleServiceId: saleService.id,
      cashSessionId: cashSession.id,
      saleId: sale.id,
      saleItemId: saleItem.id,
      cashPaymentId: cashPayment.id,
      cardPaymentId: cardPayment.id,
      saleRequestId: saleRequest.id,
      financeTitleId: financeTitle.id,
      payableTitleId: payableTitle.id,
      boletoDraftId: boletoDraft.id,
      titleOperationId: titleOperation.id,
      companyId: company.id,
      contractId: contract.id,
      settlementBatchId: batch.id,
      settlementId: settlement.id,
      manualTitleId: manualTitle.id,
    };
  });
}
