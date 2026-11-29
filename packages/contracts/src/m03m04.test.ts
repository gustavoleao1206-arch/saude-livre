import { describe, expect, it } from 'vitest';
import {
  acquisitionCostCents,
  AUDIT_ACTIONS,
  canApplyPurchaseAction,
  centsToMoney,
  costPerDoseTicks,
  dosesPerCommercialUnit,
  expiryFromMonthYear,
  isValidGtin,
  lineTotalCents,
  nfeAccessKeyCheckDigit,
  nfeKeyMismatch,
  normalizeCatalogName,
  normalizeLotNumber,
  parseNfeAccessKey,
  PERMISSION_CATALOG,
  priceVariancePercent,
  PROBLEM_CODES,
  PurchaseOrderCreateRequestSchema,
  PurchaseOrderListQuerySchema,
  STOCK_BLOCK_ORIGINS,
  STOCK_BLOCK_RELEASE_PERMISSION,
  STOCK_MOVEMENT_KINDS,
  STOCK_MOVEMENT_SIGNS,
  StockLossCreateRequestSchema,
  StockReceiptCreateRequestSchema,
  StockRecallCreateRequestSchema,
  SupplierCreateRequestSchema,
  TemperatureReadingCreateRequestSchema,
  ticksToUnitPrice,
  unitPriceToTicks,
  VaccineProductCreateRequestSchema,
} from './index.js';

/** Monta uma chave válida a partir das partes (o dígito verificador é calculado). */
const nfeKey = (cnpj: string, series = 1, number = 1234, uf = '27', yymm = '2611'): string => {
  const first43 = `${uf}${yymm}${cnpj}55${String(series).padStart(3, '0')}${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

describe('NF-e', () => {
  it('dígito verificador confere com o exemplo do manual da NF-e', () => {
    const exemplo = '52060433009911002506550120000007800267301615';
    expect(nfeAccessKeyCheckDigit(exemplo.slice(0, 43))).toBe(5);
  });

  it('decompõe a chave e confere o emitente, a série e o número', () => {
    const key = nfeKey('11222333000181', 1, 1234);
    expect(parseNfeAccessKey(key)).toMatchObject({
      issuerCnpj: '11222333000181',
      series: 1,
      number: 1234,
      model: '55',
    });
    expect(nfeKeyMismatch(key, { issuerCnpj: '11222333000181', series: 1, number: 1234 })).toBeNull();
    expect(nfeKeyMismatch(key, { issuerCnpj: '11222333000181', series: 2, number: 1234 })).toBe('series');
    expect(nfeKeyMismatch(key, { issuerCnpj: '11444777000161', series: 1, number: 1234 })).toBe('issuerCnpj');
  });

  it('aceita o CNPJ alfanumérico do emitente na chave', () => {
    const key = nfeKey('12ABC34501DE35');
    expect(parseNfeAccessKey(key)?.issuerCnpj).toBe('12ABC34501DE35');
    expect(parseNfeAccessKey(` ${key.slice(0, 20)} ${key.slice(20)} `)).not.toBeNull();
  });

  it('recusa dígito errado, modelo diferente de 55 e CNPJ inválido', () => {
    const key = nfeKey('11222333000181');
    const wrongDv = key.slice(0, 43) + String((Number(key[43]) + 1) % 10);
    expect(parseNfeAccessKey(wrongDv)).toBeNull();
    const nfce = `${key.slice(0, 20)}65${key.slice(22, 43)}`;
    expect(parseNfeAccessKey(nfce + String(nfeAccessKeyCheckDigit(nfce)))).toBeNull();
    expect(parseNfeAccessKey(nfeKey('11222333000182'))).toBeNull();
  });

  it('validade "mês/ano" vira o último dia do mês e o lote é normalizado', () => {
    expect(expiryFromMonthYear('02/2028')).toBe('2028-02-29');
    expect(expiryFromMonthYear('2027-11')).toBe('2027-11-30');
    expect(expiryFromMonthYear('13/2027')).toBeNull();
    expect(normalizeLotNumber(' ab 12-3 ')).toBe('AB12-3');
  });

  it('converte unidade comercial em doses pelos fatores da apresentação', () => {
    const product = { dosesPerVial: 10, vialsPerPack: 5 };
    expect(dosesPerCommercialUnit('pack', product)).toBe(50);
    expect(dosesPerCommercialUnit('vial', product)).toBe(10);
    expect(dosesPerCommercialUnit('dose', product)).toBe(1);
  });
});

describe('dinheiro', () => {
  it('custo de aquisição soma frete, seguro, IPI e ICMS-ST e desconta o desconto', () => {
    const cents = acquisitionCostCents({
      product: '1000.00',
      discount: '50',
      freight: '20.5',
      insurance: '0',
      other: '1.25',
      ipi: '0',
      icmsSt: '10',
    });
    expect(centsToMoney(cents)).toBe('981.75');
  });

  it('custo por dose arredonda meio para cima em 4 casas', () => {
    expect(ticksToUnitPrice(costPerDoseTicks(100_000n, 3))).toBe('333.3333');
    expect(ticksToUnitPrice(costPerDoseTicks(200n, 3))).toBe('0.6667');
    expect(ticksToUnitPrice(costPerDoseTicks(0n, 10))).toBe('0.0000');
  });

  it('valor da linha e variação de preço sobre o aprovado', () => {
    expect(centsToMoney(lineTotalCents(3, '89.9050'))).toBe('269.72');
    expect(priceVariancePercent(unitPriceToTicks('105.2'), unitPriceToTicks('100'))).toBe(5.2);
    expect(priceVariancePercent(unitPriceToTicks('95'), unitPriceToTicks('100'))).toBe(-5);
    expect(priceVariancePercent(1n, 0n)).toBeNull();
  });
});

describe('catálogo e fornecedores', () => {
  it('GTIN com dígito verificador', () => {
    expect(isValidGtin('7891000315507')).toBe(true);
    expect(isValidGtin('7891000315508')).toBe(false);
    expect(isValidGtin('12345')).toBe(false);
  });

  it('apresentação multidose exige validade depois de aberto e faixa coerente', () => {
    const base = {
      vaccineId: '01900000-0000-7000-8000-000000000001',
      manufacturer: 'Fabricante Fictício',
      tradeName: 'Vacina Fictícia',
      anvisaRegistration: '1.2345.6789.012-3',
      dosesPerVial: 10,
      vialsPerPack: 1,
    };
    const semValidade = VaccineProductCreateRequestSchema.safeParse(base);
    expect(semValidade.success).toBe(false);
    const ok = VaccineProductCreateRequestSchema.parse({ ...base, openVialHours: 6 });
    expect(ok).toMatchObject({ anvisaRegistration: '1234567890123', storageMinC: 2, storageMaxC: 8, gtin: null });
    const faixa = VaccineProductCreateRequestSchema.safeParse({
      ...base,
      openVialHours: 6,
      storageMinC: 8,
      storageMaxC: 2,
    });
    expect(faixa.success).toBe(false);
    const casas = VaccineProductCreateRequestSchema.safeParse({ ...base, openVialHours: 6, storageMinC: 2.25 });
    expect(casas.success).toBe(false);
  });

  it('nome do catálogo mantém os dígitos (HPV4 ≠ HPV9) e tira acento, caixa e pontuação', () => {
    expect(normalizeCatalogName('  Pneumocócica 13-valente ')).toBe('pneumococica 13 valente');
    expect(normalizeCatalogName('Pneumocócica 23-valente')).not.toBe(normalizeCatalogName('Pneumocócica 13-valente'));
    expect(normalizeCatalogName('HPV4')).not.toBe(normalizeCatalogName('HPV9'));
    expect(normalizeCatalogName('FEBRE   amarela')).toBe('febre amarela');
  });

  it('fornecedor sem AFE nem licença (0.13.1): os campos antigos são ignorados no cadastro', () => {
    const r = SupplierCreateRequestSchema.parse({
      cnpj: '11.444.777/0001-61',
      corporateName: 'Distribuidora Sintética',
      afeNumber: '1.23456-7',
      licenseValidUntil: '2099-12-31',
    });
    expect(r).not.toHaveProperty('afeNumber');
    expect(r).not.toHaveProperty('licenseValidUntil');
  });
});

describe('compras', () => {
  it('transições do pedido', () => {
    expect(canApplyPurchaseAction('draft', 'submit')).toBe(true);
    expect(canApplyPurchaseAction('submitted', 'reject')).toBe(true);
    expect(canApplyPurchaseAction('approved', 'approve')).toBe(false);
    expect(canApplyPurchaseAction('partially_received', 'cancel')).toBe(false);
    expect(canApplyPurchaseAction('partially_received', 'close')).toBe(true);
    expect(canApplyPurchaseAction('received', 'close')).toBe(false);
  });

  it('pedido não repete a apresentação e a fila aceita true/false na query', () => {
    const item = { productId: '01900000-0000-7000-8000-000000000002', packs: 1, packPrice: '10' };
    const pedido = PurchaseOrderCreateRequestSchema.safeParse({
      unitId: '01900000-0000-7000-8000-000000000003',
      supplierId: '01900000-0000-7000-8000-000000000004',
      items: [item, item],
    });
    expect(pedido.success).toBe(false);
    expect(PurchaseOrderListQuerySchema.parse({ awaitingMyApproval: 'true' }).awaitingMyApproval).toBe('true');
    expect(PurchaseOrderListQuerySchema.safeParse({ awaitingMyApproval: 'sim' }).success).toBe(false);
  });
});

describe('estoque', () => {
  const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  const receipt = (items: unknown[], extra: Record<string, unknown> = {}) => ({
    unitId: uuid(1),
    supplierId: uuid(2),
    invoice: {
      accessKey: nfeKey('11222333000181', 1, 1234),
      number: 1234,
      series: 1,
      issuedOn: '2026-11-10',
      issuerCnpj: '11.222.333/0001-81',
      recipientCnpj: '11444777000161',
      total: '100.00',
    },
    arrivalTemperatureC: 4.5,
    items,
    ...extra,
  });
  const item = (extra: Record<string, unknown> = {}) => ({
    productId: uuid(3),
    commercialUnit: 'pack',
    quantity: 1,
    costs: { product: '100.00' },
    lots: [{ lotNumber: 'ab123', expiresOn: '2027-06-30', doses: 10 }],
    ...extra,
  });

  it('recebimento sem pedido e bonificação exigem justificativa (decisões 9 e 16)', () => {
    expect(StockReceiptCreateRequestSchema.safeParse(receipt([item()])).success).toBe(false);
    expect(
      StockReceiptCreateRequestSchema.safeParse(receipt([item()], { withoutOrderReason: 'Urgência' })).success,
    ).toBe(true);
    const bonus = StockReceiptCreateRequestSchema.safeParse(receipt([item({ isBonus: true })]));
    expect(bonus.success).toBe(false);
    expect(bonus.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['withoutOrderReason', 'Explique a bonificação ou doação (quem doou e por quê)'],
    ]);
    expect(
      StockReceiptCreateRequestSchema.safeParse(
        receipt([item({ isBonus: true })], { withoutOrderReason: 'Doação do fabricante para a campanha' }),
      ).success,
    ).toBe(true);
    expect(
      StockReceiptCreateRequestSchema.safeParse(receipt([item({ isBonus: true, orderItemId: uuid(9) })])).success,
    ).toBe(false);
  });

  it('número da nota que não confere com a chave é recusado no campo', () => {
    const r = StockReceiptCreateRequestSchema.safeParse(
      receipt([item({ isBonus: true })], {
        withoutOrderReason: 'Doação do fabricante',
        invoice: { ...receipt([]).invoice, number: 999 },
      }),
    );
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toContain('invoice.number');
  });

  it('lote normalizado e sem repetição no item', () => {
    const ok = StockReceiptCreateRequestSchema.parse(
      receipt([item({ isBonus: true })], { withoutOrderReason: 'Doação do fabricante' }),
    );
    expect(ok.items[0]?.lots[0]?.lotNumber).toBe('AB123');
    const repetido = item({
      isBonus: true,
      lots: [
        { lotNumber: 'AB1', expiresOn: '2027-06-30', doses: 5 },
        { lotNumber: 'ab1', expiresOn: '2027-06-30', doses: 5 },
      ],
    });
    expect(StockReceiptCreateRequestSchema.safeParse(receipt([repetido])).success).toBe(false);
  });

  it('perda "outro" exige descrição; recolhimento exige vacina ou fabricante', () => {
    const perda = { unitId: uuid(1), lotId: uuid(2), doses: 1, reason: 'other' };
    expect(StockLossCreateRequestSchema.safeParse(perda).success).toBe(false);
    expect(StockLossCreateRequestSchema.safeParse({ ...perda, note: 'Frasco contaminado' }).success).toBe(true);
    expect(StockRecallCreateRequestSchema.safeParse({ lotNumber: 'X1', reason: 'Alerta do fabricante' }).success).toBe(
      false,
    );
  });

  it('leitura de temperatura coerente (mínima ≤ atual ≤ máxima)', () => {
    const base = { currentC: 5, measuredAt: '2026-11-12T08:00:00Z' };
    expect(TemperatureReadingCreateRequestSchema.safeParse({ ...base, minC: 6 }).success).toBe(false);
    expect(TemperatureReadingCreateRequestSchema.safeParse({ ...base, minC: 3.2, maxC: 7.9 }).success).toBe(true);
  });

  it('todo tipo de movimento tem sinais e toda origem de bloqueio tem quem libera', () => {
    for (const kind of STOCK_MOVEMENT_KINDS) expect(STOCK_MOVEMENT_SIGNS[kind]).toBeDefined();
    for (const origin of STOCK_BLOCK_ORIGINS) expect(origin in STOCK_BLOCK_RELEASE_PERMISSION).toBe(true);
  });
});

describe('catálogos do pacote (0.4.0)', () => {
  it('todo código de escrita tem a leitura do mesmo módulo (regra 0.3.3 e rollout do seed)', () => {
    const codes = new Set<string>(PERMISSION_CATALOG.map((p) => p.code));
    for (const entry of PERMISSION_CATALOG) {
      if (entry.code.endsWith('.read') || entry.module === 'core' || entry.module === 'admin') continue;
      expect(codes.has(`${entry.code.split('.')[0]}.read`), entry.code).toBe(true);
    }
  });

  it('as permissões que bloqueiam a rede inteira são sensíveis e só de rede', () => {
    for (const code of ['stock.recall.manage', 'stock.catalog.manage']) {
      expect(PERMISSION_CATALOG.find((p) => p.code === code)).toMatchObject({ sensitive: true, networkOnly: true });
    }
    expect(PERMISSION_CATALOG.find((p) => p.code === 'purchases.approve')).toMatchObject({ sensitive: true });
  });

  it('códigos de erro e ações de auditoria sem repetição, no formato do banco', () => {
    const problems = PROBLEM_CODES.map((p) => p.code);
    expect(new Set(problems).size).toBe(problems.length);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const action of AUDIT_ACTIONS) expect(action).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
  });
});
