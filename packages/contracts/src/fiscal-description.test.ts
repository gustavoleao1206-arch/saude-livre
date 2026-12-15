import { describe, expect, it } from 'vitest';
import {
  approximateTaxesText,
  buildFiscalDescription,
  computeIbsCbs,
  FISCAL_DEFAULT_ITEM_TEMPLATE,
  FISCAL_DEFAULT_NOTE_TEMPLATE,
  FISCAL_DEFAULT_SERVICE_DESCRIPTION,
  FISCAL_DESCRIPTION_DEFAULT_FIELDS,
  FISCAL_DESCRIPTION_MAX_LENGTH,
  fiscalEffectiveRate,
  fiscalIssCents,
  fiscalTemplateHiddenFields,
  formatFiscalMoney,
  validateFiscalTemplates,
  type FiscalDescriptionEntry,
  type FiscalDescriptionSettings,
} from './fiscal-description.js';

/*
 * ADR-0049 (0.60.0): descrição automática da NFS-e e o cálculo do IBS/CBS. Dados fictícios (nomes de vacina e lotes
 * inventados para o teste; nunca vão a uma nota real).
 */

const settings: FiscalDescriptionSettings = {
  serviceDescription: FISCAL_DEFAULT_SERVICE_DESCRIPTION,
  noteTemplate: FISCAL_DEFAULT_NOTE_TEMPLATE,
  itemTemplate: FISCAL_DEFAULT_ITEM_TEMPLATE,
  fields: FISCAL_DESCRIPTION_DEFAULT_FIELDS,
  groupItems: true,
};

const dose = (over: Partial<FiscalDescriptionEntry> = {}): FiscalDescriptionEntry => ({
  kind: 'vaccine',
  name: 'Vacina Teste A',
  manufacturer: 'Fabricante Fictício',
  lotNumber: 'TST001',
  expiresOn: '2028-08-15',
  applied: true,
  appliedOn: '2026-12-15',
  quantity: 1,
  unitPriceCents: 35000n,
  discountCents: 0n,
  totalCents: 35000n,
  packageName: null,
  patient: { name: 'Pessoa Fictícia', cpf: '52998224725', birthDate: '2020-01-02' },
  ...over,
});

const ok = (r: ReturnType<typeof buildFiscalDescription>) => {
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  return r;
};

describe('descrição automática: o exemplo do pedido', () => {
  it('três vacinas aplicadas, com lote, validade, valores e o total', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 120500n,
        entries: [
          dose(),
          dose({
            name: 'Vacina Teste B',
            lotNumber: 'TST002',
            expiresOn: '2028-11-20',
            unitPriceCents: 55000n,
            totalCents: 55000n,
          }),
          dose({
            name: 'Vacina Teste C',
            lotNumber: 'TST003',
            expiresOn: '2028-06-10',
            unitPriceCents: 30500n,
            totalCents: 30500n,
          }),
        ],
      }),
    );
    expect(r.mode).toBe('full');
    expect(r.description).toBe(
      [
        FISCAL_DEFAULT_SERVICE_DESCRIPTION,
        'VACINAS APLICADAS:',
        '01 – Vacina Teste A / Quantidade: 01 dose / Lote: TST001 / Validade: 15/08/2028 / Valor unitário: R$ 350,00 / Valor total: R$ 350,00',
        '02 – Vacina Teste B / Quantidade: 01 dose / Lote: TST002 / Validade: 20/11/2028 / Valor unitário: R$ 550,00 / Valor total: R$ 550,00',
        '03 – Vacina Teste C / Quantidade: 01 dose / Lote: TST003 / Validade: 10/06/2028 / Valor unitário: R$ 305,00 / Valor total: R$ 305,00',
        'VALOR TOTAL DOS SERVIÇOS: R$ 1.205,00',
      ].join('\n'),
    );
    expect(r.additionalInfo).toBeNull();
  });

  it('dados pessoais e de saúde ficam fora por padrão (o modelo os cita, mas o interruptor está desligado)', () => {
    const r = ok(buildFiscalDescription({ settings, expectedTotalCents: 35000n, entries: [dose()] }));
    expect(r.description).not.toMatch(/Pessoa Fictícia|529|Nascimento|Aplicação:|Fabricante/);
  });
});

describe('descrição automática: agrupamento e lotes', () => {
  it('a mesma vacina com lotes diferentes fica em linhas separadas', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 70000n,
        entries: [dose(), dose({ lotNumber: 'TST009', expiresOn: '2029-01-31' })],
      }),
    );
    expect(r.lines).toHaveLength(2);
    expect(r.description).toContain('Lote: TST001');
    expect(r.description).toContain('Lote: TST009 / Validade: 31/01/2029');
  });

  it('mesmo produto, lote, validade e valor unitário: uma linha, quantidade e totais somados', () => {
    const r = ok(buildFiscalDescription({ settings, expectedTotalCents: 70000n, entries: [dose(), dose()] }));
    expect(r.lines).toHaveLength(1);
    expect(r.description).toContain(
      'Quantidade: 02 doses / Lote: TST001 / Validade: 15/08/2028 / Valor unitário: R$ 350,00 / Valor total: R$ 700,00',
    );
  });

  it('sem agrupar, uma linha por entrada', () => {
    const r = ok(
      buildFiscalDescription({
        settings: { ...settings, groupItems: false },
        expectedTotalCents: 70000n,
        entries: [dose(), dose()],
      }),
    );
    expect(r.lines).toHaveLength(2);
  });

  it('com o nome do paciente ligado, doses de pessoas diferentes não se juntam', () => {
    const r = ok(
      buildFiscalDescription({
        settings: { ...settings, fields: [...FISCAL_DESCRIPTION_DEFAULT_FIELDS, 'patient_name'] },
        expectedTotalCents: 70000n,
        entries: [dose(), dose({ patient: { name: 'Outra Pessoa', cpf: null, birthDate: null } })],
      }),
    );
    expect(r.lines).toHaveLength(2);
    expect(r.description).toContain('Paciente: Outra Pessoa');
  });

  it('desconto: a linha mostra o desconto e o total líquido; a soma fecha com a nota', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 31500n,
        entries: [dose({ discountCents: 3500n, totalCents: 31500n })],
      }),
    );
    expect(r.description).toContain('Valor unitário: R$ 350,00 / Desconto: R$ 35,00 / Valor total: R$ 315,00');
    expect(r.description).toContain('VALOR TOTAL DOS SERVIÇOS: R$ 315,00');
  });

  it('aplicação futura (pacote ou venda antecipada): sem lote inventado, "vacinas contratadas"', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 60000n,
        entries: [
          dose({
            applied: false,
            appliedOn: null,
            lotNumber: null,
            expiresOn: null,
            manufacturer: null,
            packageName: 'Pacote Bebê',
            unitPriceCents: 30000n,
            totalCents: 30000n,
          }),
          dose({
            applied: false,
            appliedOn: null,
            lotNumber: null,
            expiresOn: null,
            manufacturer: null,
            packageName: 'Pacote Bebê',
            unitPriceCents: 30000n,
            totalCents: 30000n,
          }),
        ],
      }),
    );
    expect(r.description).toContain('VACINAS CONTRATADAS:');
    expect(r.description).not.toContain('VACINAS APLICADAS');
    expect(r.description).toContain(
      'Vacina Teste A (pacote Pacote Bebê) / Quantidade: 02 doses / Lote: a registrar na aplicação / Valor unitário',
    );
    expect(r.warnings.join(' ')).toMatch(/sem aplicação registrada/);
  });

  it('aplicação parcial do pacote: a aplicada com lote, a pendente sem lote, e "VACINAS:"', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 70000n,
        entries: [
          dose(),
          dose({ applied: false, appliedOn: null, lotNumber: null, expiresOn: null, manufacturer: null }),
        ],
      }),
    );
    expect(r.description.split('\n')[1]).toBe('VACINAS:');
    expect(r.lines).toHaveLength(2);
  });

  it('serviço sem vacina sai em "SERVIÇOS"', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 45000n,
        entries: [
          dose(),
          dose({
            kind: 'service',
            name: 'Aplicação domiciliar',
            lotNumber: null,
            expiresOn: null,
            manufacturer: null,
            applied: false,
            appliedOn: null,
            unitPriceCents: 10000n,
            totalCents: 10000n,
            patient: null,
          }),
        ],
      }),
    );
    expect(r.description).toContain(
      'SERVIÇOS:\n02 – Aplicação domiciliar / Quantidade: 01 / Valor unitário: R$ 100,00 / Valor total: R$ 100,00',
    );
  });
});

describe('descrição automática: recusas', () => {
  it('lote sem validade não vai para a nota', () => {
    const r = buildFiscalDescription({ settings, expectedTotalCents: 35000n, entries: [dose({ expiresOn: null })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.code)).toEqual(['lot_without_expiry']);
  });

  it('aplicação registrada sem lote é recusada', () => {
    const r = buildFiscalDescription({
      settings,
      expectedTotalCents: 35000n,
      entries: [dose({ lotNumber: null, expiresOn: null })],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe('applied_without_lot');
  });

  it('a soma dos itens precisa fechar com o valor da nota', () => {
    const r = buildFiscalDescription({ settings, expectedTotalCents: 35001n, entries: [dose()] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe('total_mismatch');
  });

  it('preço, quantidade, desconto e total que não fecham', () => {
    const r = buildFiscalDescription({ settings, expectedTotalCents: 30000n, entries: [dose({ totalCents: 30000n })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe('line_inconsistent');
  });

  it('venda sem itens', () => {
    const r = buildFiscalDescription({ settings, expectedTotalCents: 0n, entries: [] });
    expect(r.ok).toBe(false);
  });
});

describe('descrição automática: limite de 2.000 caracteres', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      dose({ name: `Vacina Teste de Nome Comprido Número ${String(i + 1)}`, lotNumber: `LOTE${String(1000 + i)}` }),
    );

  it('passa para a compacta quando a completa não cabe', () => {
    const r = ok(buildFiscalDescription({ settings, expectedTotalCents: 35000n * 14n, entries: many(14) }));
    expect(r.mode).toBe('compact');
    expect(r.description.length).toBeLessThanOrEqual(FISCAL_DESCRIPTION_MAX_LENGTH);
    expect(r.description).toContain('| Lote LOTE1000 | Val 15/08/2028');
  });

  it('se nem a compacta couber, as vacinas vão para as informações complementares, sem cortar nada', () => {
    const r = ok(buildFiscalDescription({ settings, expectedTotalCents: 35000n * 30n, entries: many(30) }));
    expect(r.mode).toBe('split');
    expect(r.description).toContain('(continua nas informações complementares)');
    expect(r.description.length).toBeLessThanOrEqual(FISCAL_DESCRIPTION_MAX_LENGTH);
    expect(r.additionalInfo!.length).toBeLessThanOrEqual(2000);
    expect(r.additionalInfo).toMatch(/^VACINAS \(continuação\):/);
    // xInfComp (TSString): uma linha só, só Latin-1 (o leiaute recusa quebra de linha e travessão tipográfico).
    expect(r.additionalInfo).not.toMatch(/\n/);
    expect(Array.from(r.additionalInfo!).every((ch) => ch.codePointAt(0)! <= 0xff)).toBe(true);
    expect(r.additionalInfo).toContain(' | ');
    for (let i = 0; i < 30; i++) expect(`${r.description}\n${r.additionalInfo!}`).toContain(`LOTE${String(1000 + i)}`);
  });

  it('se não couber em lugar nenhum, a nota não sai (nada é omitido em silêncio)', () => {
    const r = buildFiscalDescription({ settings, expectedTotalCents: 35000n * 60n, entries: many(60) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe('too_long');
  });
});

describe('modelos', () => {
  it('o padrão é válido', () => {
    expect(validateFiscalTemplates(FISCAL_DEFAULT_NOTE_TEMPLATE, FISCAL_DEFAULT_ITEM_TEMPLATE)).toEqual([]);
  });

  it('recusa variável desconhecida, fora do lugar e a nota sem {{vacinas}}', () => {
    const issues = validateFiscalTemplates('{{descricao_servico}} {{lote}}\n{{custo}}', '{{nome_vacina}} {{vacinas}}');
    expect(issues.map((i) => i.message)).toEqual([
      '{{lote}} só vale no modelo da linha de cada vacina',
      'Variável desconhecida: {{custo}}',
      'O modelo da nota precisa de {{vacinas}} uma vez, numa linha só dela',
      '{{vacinas}} só vale no modelo da nota',
    ]);
  });

  it('avisa quais campos do modelo estão desligados', () => {
    expect(
      fiscalTemplateHiddenFields(
        FISCAL_DEFAULT_NOTE_TEMPLATE,
        FISCAL_DEFAULT_ITEM_TEMPLATE,
        FISCAL_DESCRIPTION_DEFAULT_FIELDS,
      ),
    ).toEqual(['manufacturer', 'application_date', 'patient_name', 'patient_cpf', 'patient_birth_date']);
  });

  it('CPF do paciente: mascarado na prévia, inteiro na nota (só com o interruptor ligado)', () => {
    const on = { ...settings, fields: [...FISCAL_DESCRIPTION_DEFAULT_FIELDS, 'patient_cpf' as const] };
    expect(
      ok(
        buildFiscalDescription({ settings: on, expectedTotalCents: 35000n, entries: [dose()], maskPersonalData: true }),
      ).description,
    ).toContain('CPF: ***.982.247-**');
    expect(
      ok(buildFiscalDescription({ settings: on, expectedTotalCents: 35000n, entries: [dose()] })).description,
    ).toContain('CPF: 529.982.247-25');
  });
});

describe('IBS e CBS (LC 214/2025) e ISS', () => {
  const rates2026 = { cbs: '0.90', ibsState: '0.10', ibsMunicipal: '0.00' };
  const red60 = { cbs: '60.00', ibsState: '60.00', ibsMunicipal: '60.00' };

  it('alíquota efetiva = nominal × (1 − redução)', () => {
    expect(fiscalEffectiveRate('0.90', '60')).toBe('0.36');
    expect(fiscalEffectiveRate('0.10', '60')).toBe('0.04');
    expect(fiscalEffectiveRate('0.00', '60')).toBe('0.00');
    expect(fiscalEffectiveRate('8.80', '0')).toBe('8.80');
  });

  it('regressão da nota de referência: R$ 580,00, ISS 3%, base R$ 562,60, CBS R$ 2,03, IBS R$ 0,23', () => {
    const iss = fiscalIssCents(58000n, '3.00');
    expect(iss).toBe(1740n);
    const r = computeIbsCbs({
      serviceCents: 58000n,
      unconditionalDiscountCents: 0n,
      issCents: iss,
      pisCofinsCents: 0n,
      excludeIss: true,
      excludePisCofins: true,
      nominal: rates2026,
      reduction: red60,
    });
    expect(r.baseCents).toBe(56260n);
    expect(r.cbs).toEqual({ nominalRate: '0.90', reduction: '60.00', effectiveRate: '0.36', amountCents: 203n });
    expect(r.ibsState.amountCents).toBe(23n);
    expect(r.ibsMunicipal.amountCents).toBe(0n);
    expect(formatFiscalMoney(r.totalCents)).toBe('R$ 2,26');
  });

  it('a redução entra uma vez só (aplicar de novo sobre a efetiva daria outro valor)', () => {
    const once = computeIbsCbs({
      serviceCents: 58000n,
      unconditionalDiscountCents: 0n,
      issCents: 1740n,
      pisCofinsCents: 0n,
      excludeIss: true,
      excludePisCofins: true,
      nominal: rates2026,
      reduction: red60,
    });
    const twice = computeIbsCbs({
      serviceCents: 58000n,
      unconditionalDiscountCents: 0n,
      issCents: 1740n,
      pisCofinsCents: 0n,
      excludeIss: true,
      excludePisCofins: true,
      nominal: { cbs: once.cbs.effectiveRate, ibsState: once.ibsState.effectiveRate, ibsMunicipal: '0.00' },
      reduction: red60,
    });
    expect(twice.cbs.amountCents).not.toBe(once.cbs.amountCents);
  });

  it('competência com outra regra (ex.: 2027 sem excluir o PIS/COFINS) muda só pelos parâmetros', () => {
    const r = computeIbsCbs({
      serviceCents: 58000n,
      unconditionalDiscountCents: 0n,
      issCents: 1740n,
      pisCofinsCents: 500n,
      excludeIss: true,
      excludePisCofins: false,
      nominal: { cbs: '1.00', ibsState: '0.05', ibsMunicipal: '0.05' },
      reduction: red60,
    });
    expect(r.baseCents).toBe(56260n);
    expect(r.cbs.effectiveRate).toBe('0.40');
    expect(r.ibsMunicipal.effectiveRate).toBe('0.02');
  });
});

describe('tributos aproximados (Lei 12.741/2012)', () => {
  it('na nota, as informações complementares saem numa linha, em Latin-1', () => {
    const r = ok(
      buildFiscalDescription({
        settings,
        expectedTotalCents: 35000n,
        entries: [dose()],
        additionalInfo: approximateTaxesText(35000n, {
          federal: '13.45',
          state: '0.00',
          municipal: '5.00',
          source: 'IBPT',
          version: '26.2.D',
        }),
      }),
    );
    expect(r.additionalInfo).toBe(
      'Tributos aproximados conforme Lei nº 12.741/2012: Federais: R$ 47,08 (13,45%) / Estaduais: R$ 0,00 (0,00%) / Municipais: R$ 17,50 (5,00%) / Fonte: IBPT - versão 26.2.D.',
    );
  });

  it('o texto das informações complementares', () => {
    expect(
      approximateTaxesText(58000n, {
        federal: '13.45',
        state: '0.00',
        municipal: '5.00',
        source: 'IBPT',
        version: '26.2.D',
      }),
    ).toBe(
      'Tributos aproximados conforme Lei nº 12.741/2012: Federais: R$ 78,01 (13,45%) / Estaduais: R$ 0,00 (0,00%) / Municipais: R$ 29,00 (5,00%) / Fonte: IBPT – versão 26.2.D.',
    );
  });
});
