import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  PERMISSION_CATALOG,
  packageAllocationCents,
  packageDueDates,
  packageUsableUntil,
  packageRefundCents,
  PackageTermDraftRequestSchema,
  type PackageRefundDoseState,
  SaleCreateRequestSchema,
  SaleItemRequestSchema,
  VaccinePackageCreateRequestSchema,
  VaccinePackageUpdateRequestSchema,
  VaccinePackageVersionCreateRequestSchema,
} from './index.js';

const A = '0190f5d6-0000-7000-8000-00000000000a';
const B = '0190f5d6-0000-7000-8000-00000000000b';

describe('M09: catálogo de pacotes', () => {
  const base = { name: 'Pacote 1º ano', items: [{ vaccineId: A, doses: 3, intervalDays: 60 }] };

  it('aceita a composição e preenche os opcionais', () => {
    const v = VaccinePackageCreateRequestSchema.parse(base);
    expect(v).toEqual({
      name: 'Pacote 1º ano',
      description: null,
      ageFromMonths: null,
      ageToMonths: null,
      items: [{ vaccineId: A, doses: 3, intervalDays: 60 }],
      usageMonths: null,
      unitIds: [],
    });
  });

  it('recusa composição vazia, vacina repetida e doses fora do limite', () => {
    expect(VaccinePackageCreateRequestSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    const repetida = { ...base, items: [base.items[0], { vaccineId: A, doses: 1 }] };
    expect(VaccinePackageCreateRequestSchema.safeParse(repetida).success).toBe(false);
    for (const doses of [0, 11, 1.5]) {
      expect(VaccinePackageCreateRequestSchema.safeParse({ ...base, items: [{ vaccineId: A, doses }] }).success).toBe(
        false,
      );
    }
  });

  it('o intervalo só vale para mais de uma dose', () => {
    const r = VaccinePackageCreateRequestSchema.safeParse({
      ...base,
      items: [{ vaccineId: B, doses: 1, intervalDays: 30 }],
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['items', 0, 'intervalDays']);
  });

  it('a idade final não fica abaixo da inicial', () => {
    const r = VaccinePackageCreateRequestSchema.safeParse({ ...base, ageFromMonths: 12, ageToMonths: 6 });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['ageToMonths']);
    expect(
      VaccinePackageUpdateRequestSchema.safeParse({ name: 'X1', version: 1, ageFromMonths: 0, ageToMonths: 0 }).success,
    ).toBe(true);
  });

  it('a composição nova pede a versão do cadastro', () => {
    expect(VaccinePackageVersionCreateRequestSchema.safeParse({ items: base.items }).success).toBe(false);
    expect(VaccinePackageVersionCreateRequestSchema.safeParse({ version: 2, items: base.items }).success).toBe(true);
  });

  it('o termo tem ao menos 20 caracteres', () => {
    expect(PackageTermDraftRequestSchema.safeParse({ body: 'curto' }).success).toBe(false);
    expect(PackageTermDraftRequestSchema.safeParse({ body: 'Termo de adesão ao pacote de vacinação.' }).success).toBe(
      true,
    );
  });

  it('gerir pacotes é só de rede e sensível; as ações de auditoria existem', () => {
    const manage = PERMISSION_CATALOG.find((p) => p.code === 'packages.manage');
    expect(manage).toMatchObject({ module: 'packages', sensitive: true, networkOnly: true });
    expect(AUDIT_ACTIONS).toEqual(
      expect.arrayContaining(['package.created', 'package.version_created', 'package_term.published']),
    );
  });
});

describe('M09: rateio do pacote', () => {
  it('fecha no centavo, na proporção do preço avulso', () => {
    // Avulso 150 + 150 + 89,90 = 389,90; pacote por 333,33.
    const parts = packageAllocationCents(33_333n, [15_000n, 15_000n, 8_990n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(33_333n);
    expect(parts).toEqual([12_824n, 12_824n, 7_685n]);
  });

  it('com desconto que zera o item, todas as partes ficam em zero', () => {
    expect(packageAllocationCents(0n, [100n, 200n])).toEqual([0n, 0n]);
  });

  it('recusa dose sem preço avulso e pacote sem doses', () => {
    expect(() => packageAllocationCents(100n, [100n, 0n])).toThrow(RangeError);
    expect(() => packageAllocationCents(100n, [])).toThrow(RangeError);
  });
});

describe('M09: devolução do pacote (P4 e P7)', () => {
  const dose = (listPriceCents: bigint, state: PackageRefundDoseState) => ({ listPriceCents, state });
  // Pacote de 3 doses de R$ 150,00 avulsas, vendido por R$ 360,00.
  const T = 36_000n;

  it.each([
    {
      caso: 'nada aplicado, cancela tudo: devolve tudo',
      doses: [dose(15_000n, 'cancelled'), dose(15_000n, 'cancelled'), dose(15_000n, 'cancelled')],
      ja: 0n,
      devolve: 36_000n,
    },
    {
      caso: 'uma aplicada, cancela o resto: a aplicada pelo avulso',
      doses: [dose(15_000n, 'applied'), dose(15_000n, 'cancelled'), dose(15_000n, 'cancelled')],
      ja: 0n,
      devolve: 21_000n,
    },
    {
      caso: 'cancela uma e mantém duas: as que ficam passam a valer pelo avulso',
      doses: [dose(15_000n, 'kept'), dose(15_000n, 'kept'), dose(15_000n, 'cancelled')],
      ja: 0n,
      devolve: 6_000n,
    },
    {
      caso: 'segunda vez: desconta o que já foi devolvido',
      doses: [dose(15_000n, 'cancelled'), dose(15_000n, 'cancelled'), dose(15_000n, 'cancelled')],
      ja: 6_000n,
      devolve: 30_000n,
    },
    {
      caso: 'duas aplicadas: devolve só a diferença',
      doses: [dose(15_000n, 'applied'), dose(15_000n, 'applied'), dose(15_000n, 'cancelled')],
      ja: 0n,
      devolve: 6_000n,
    },
    {
      caso: 'avulso das aplicadas acima do pago: não devolve nem cobra',
      doses: [dose(20_000n, 'applied'), dose(20_000n, 'applied'), dose(20_000n, 'cancelled')],
      ja: 0n,
      devolve: 0n,
    },
    {
      caso: 'já devolvido acima do permitido: zero',
      doses: [dose(15_000n, 'applied'), dose(15_000n, 'kept'), dose(15_000n, 'cancelled')],
      ja: 6_000n,
      devolve: 0n,
    },
  ])('$caso', ({ doses, ja, devolve }) => {
    expect(packageRefundCents({ itemTotalCents: T, doses, alreadyRefundedCents: ja })).toBe(devolve);
  });

  it('recusa valores negativos', () => {
    expect(() => packageRefundCents({ itemTotalCents: -1n, doses: [], alreadyRefundedCents: 0n })).toThrow(RangeError);
  });
});

describe('M09: o pacote como item da venda (0.14.1)', () => {
  const item = { itemKind: 'package', itemId: A, beneficiaryPersonId: B, quantity: 1 } as const;

  it('um pacote por item, sem "quando aplicar"', () => {
    expect(SaleItemRequestSchema.safeParse(item).success).toBe(true);
    expect(SaleItemRequestSchema.safeParse({ ...item, quantity: 2 }).success).toBe(false);
    expect(SaleItemRequestSchema.safeParse({ ...item, intent: 'scheduled' }).success).toBe(false);
  });

  it('na venda a pessoa, o pacote pede o beneficiário; na venda à empresa, não entra', () => {
    const pessoa = { unitId: A, payerPersonId: B, items: [{ ...item, beneficiaryPersonId: null }] };
    const semBeneficiario = SaleCreateRequestSchema.safeParse(pessoa);
    expect(semBeneficiario.error?.issues.map((i) => i.path.join('.'))).toEqual(['items.0.beneficiaryPersonId']);
    const empresa = SaleCreateRequestSchema.safeParse({
      unitId: A,
      customerKind: 'company',
      contractId: B,
      items: [item],
    });
    expect(empresa.error?.issues.map((i) => i.message)).toEqual(['O pacote é vendido só à pessoa']);
  });
});

describe('M09: previsão das doses do pacote (P3)', () => {
  const venda = '2026-01-10T12:00:00.000Z';
  const gripe = (doseIndex: number, appliedAt: string | null = null) => ({
    position: 1,
    doseIndex,
    intervalDays: 30,
    appliedAt,
  });

  it('a 1ª dose de cada vacina vale da venda; as seguintes, da anterior mais o intervalo', () => {
    const hpv = { position: 2, doseIndex: 1, intervalDays: null, appliedAt: null };
    expect(packageDueDates(venda, [gripe(1), gripe(2), gripe(3), hpv])).toEqual([
      '2026-01-10T12:00:00.000Z',
      '2026-02-09T12:00:00.000Z',
      '2026-03-11T12:00:00.000Z',
      '2026-01-10T12:00:00.000Z',
    ]);
  });

  it('a dose aplicada move a previsão das seguintes', () => {
    expect(packageDueDates(venda, [gripe(1, '2026-03-01T15:00:00.000Z'), gripe(2)])).toEqual([
      '2026-01-10T12:00:00.000Z',
      '2026-03-31T15:00:00.000Z',
    ]);
  });
});

describe('M09: condições do pacote (0.19.0, Q1 e Q2)', () => {
  it('o prazo soma os meses à data da confirmação, no último dia do mês quando falta o dia', () => {
    expect(packageUsableUntil('2026-11-28', null)).toBeNull();
    expect(packageUsableUntil('2026-11-28', 12)).toBe('2027-11-28');
    expect(packageUsableUntil('2027-01-31', 1)).toBe('2027-02-28');
    expect(packageUsableUntil('2028-01-31', 1)).toBe('2028-02-29');
    expect(packageUsableUntil('2026-12-15', 3)).toBe('2027-03-15');
  });

  it('o prazo e as unidades vêm na versão nova; sem eles, sem prazo e só a unidade da venda', () => {
    const items = [{ vaccineId: A, doses: 1 }];
    expect(VaccinePackageVersionCreateRequestSchema.parse({ version: 1, items })).toMatchObject({
      usageMonths: null,
      unitIds: [],
    });
    expect(VaccinePackageCreateRequestSchema.safeParse({ name: 'Pacote X', items, unitIds: [B, B] }).success).toBe(
      false,
    );
    expect(VaccinePackageCreateRequestSchema.safeParse({ name: 'Pacote X', items, usageMonths: 0 }).success).toBe(
      false,
    );
  });
});
