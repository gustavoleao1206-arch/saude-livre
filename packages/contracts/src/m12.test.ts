import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTION_LABELS,
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  PERMISSION_CATALOG,
  PROBLEM_CODES,
  REPORT_CATALOG,
  REPORT_CODES,
  REPORT_GROUP_COLUMNS,
  REPORT_MAX_ROWS,
  REPORT_TIME_GROUPS,
  type ReportTable,
  ReportTableSchema,
  reportCellMatches,
  reportCodeBySlug,
  reportColumns,
  reportComparedPeriod,
  reportCsvText,
  applyReportQueryRules,
  CNPJ_LOOKUP_SOURCE_LABELS,
  CreateUnitRequestSchema,
  formatCnae,
  LegalEntityReceitaSchema,
  UpdateUnitRequestSchema,
  ReportQuerySchema,
  reportFileName,
  reportMeasures,
  reportPeriodDays,
  reportQuerySchema,
  reportToCsv,
  reportVariation,
  SENSITIVE_PERMISSION_CODES,
} from './index.js';

const U1 = '0190f5d6-0000-7000-8000-0000000000a1';
const U2 = '0190f5d6-0000-7000-8000-0000000000a2';
const V = '0190f5d6-0000-7000-8000-0000000000b1';

describe('M12: catálogo', () => {
  it('tem uma definição por código, com o código, um trecho de URL único e o padrão primeiro', () => {
    const slugs = REPORT_CODES.map((code) => REPORT_CATALOG[code].slug);
    expect(new Set(slugs).size).toBe(REPORT_CODES.length);
    for (const code of REPORT_CODES) {
      const definition = REPORT_CATALOG[code];
      expect(definition.code).toBe(code);
      expect(definition.groups.length).toBeGreaterThan(0);
      expect(reportCodeBySlug(definition.slug)).toBe(code);
      expect(definition.slug).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
    expect(reportCodeBySlug('nao-existe')).toBeNull();
  });

  it('a 1ª entrega (RL1) é dos oito operacionais; o cadastral (0.21.0) é gerencial', () => {
    const operational = REPORT_CODES.filter((code) => REPORT_CATALOG[code].category === 'operational');
    expect(operational).toHaveLength(8);
    expect(REPORT_CATALOG.registry).toMatchObject({
      category: 'management',
      period: 'none',
      groups: ['legal_entity', 'unit'],
    });
  });

  it('nenhuma coluna de nenhum relatório traz dado pessoal de paciente (RL4)', () => {
    const person =
      /patient|paciente|cpf|cns|birth|nasc|phone|telefone|email|e-mail|guardian|respons|sexo|\bsex\b|socio|sócio|qsa/i;
    // O endereço só no cadastral, que é de pessoa jurídica e de unidade (ADR-0022).
    const address = /address|endere/i;
    for (const code of REPORT_CODES) {
      for (const group of REPORT_CATALOG[code].groups) {
        for (const column of reportColumns(code, group, REPORT_CATALOG[code].compare ? 'previous_period' : 'none')) {
          expect(`${column.key} ${column.label}`).not.toMatch(person);
          if (code !== 'registry') expect(`${column.key} ${column.label}`).not.toMatch(address);
        }
      }
    }
  });

  it('colunas: rótulo do agrupamento + medidas; a comparação acrescenta o comparado e a variação das comparáveis', () => {
    const plain = reportColumns('applied-doses', 'vaccine');
    expect(plain.map((c) => c.key)).toEqual(['vaccine', 'applied', 'reversed']);
    const compared = reportColumns('applied-doses', 'vaccine', 'previous_period');
    expect(compared.map((c) => c.key)).toEqual([
      'vaccine',
      'applied',
      'appliedPrevious',
      'appliedVariation',
      'reversed',
    ]);
    expect(compared.find((c) => c.key === 'appliedVariation')?.type).toBe('percent');
    expect(compared.find((c) => c.key === 'appliedPrevious')?.type).toBe('integer');
  });

  it('as medidas mudam por agrupamento quando o relatório pede', () => {
    expect(reportMeasures('expiry', 'lot').map((x) => x.key)).toEqual(['daysLeft', 'onHand', 'cost']);
    expect(reportMeasures('expiry', 'vaccine').map((x) => x.key)).toContain('costAtRisk');
    expect(
      reportColumns('cash-sessions', 'session')
        .slice(0, 5)
        .map((c) => c.key),
    ).toEqual(REPORT_GROUP_COLUMNS.session.map((c) => c.key));
    expect(reportMeasures('cash-sessions', 'operator').map((x) => x.key)).toContain('sessionsWithDifference');
  });

  it('o esperado e a diferença do caixa são restritos a quem confere (S1)', () => {
    const restricted = reportMeasures('cash-sessions', 'session').filter((x) => x.restricted === 'cash_review');
    expect(restricted.map((x) => x.key)).toEqual(['closingExpected', 'difference']);
  });

  it('as colunas de cada combinação não se repetem e seguem o formato de chave', () => {
    for (const code of REPORT_CODES) {
      for (const group of REPORT_CATALOG[code].groups) {
        const keys = reportColumns(code, group, 'previous_year').map((c) => c.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const key of keys) expect(key).toMatch(/^[a-z][A-Za-z0-9]*$/);
      }
    }
  });
});

describe('M12: períodos e variação', () => {
  it('conta os dias do período com o primeiro e o último', () => {
    expect(reportPeriodDays('2026-11-01', '2026-11-30')).toBe(30);
    expect(reportPeriodDays('2026-11-28', '2026-11-28')).toBe(1);
  });

  it('o período anterior tem a mesma duração e termina na véspera', () => {
    expect(reportComparedPeriod('2026-11-01', '2026-11-30', 'previous_period')).toEqual({
      from: '2026-10-02',
      to: '2026-10-31',
    });
    expect(reportComparedPeriod('2026-03-01', '2026-03-01', 'previous_period')).toEqual({
      from: '2026-02-28',
      to: '2026-02-28',
    });
  });

  it('o mesmo período do ano anterior leva 29/02 para 28/02', () => {
    expect(reportComparedPeriod('2028-02-01', '2028-02-29', 'previous_year')).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
    expect(reportComparedPeriod('2026-11-01', '2026-11-30', 'none')).toBeNull();
  });

  it('a variação tem uma casa e é nula sem o comparado', () => {
    expect(reportVariation(150, 100)).toBe(50);
    expect(reportVariation(2, 3)).toBe(-33.3);
    expect(reportVariation(5, 0)).toBeNull();
    expect(reportVariation(0, 4)).toBe(-100);
  });
});

describe('M12: consulta', () => {
  it('aplica os padrões e lê a lista de unidades', () => {
    const q = reportQuerySchema('applied-doses').parse({
      unitIds: `${U1},${U2.toUpperCase()}`,
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(q).toEqual({
      unitIds: [U1, U2],
      from: '2026-11-01',
      to: '2026-11-30',
      groupBy: 'vaccine',
      compare: 'none',
      vaccineId: null,
      packageId: null,
      lossReason: null,
    });
    expect(reportQuerySchema('applied-doses').parse({ from: '2026-11-01', to: '2026-11-01' }).unitIds).toBeNull();
  });

  const issues = (code: Parameters<typeof reportQuerySchema>[0], raw: Record<string, string>) => {
    const result = reportQuerySchema(code).safeParse(raw);
    return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  };

  it('exige o período, na ordem e até 366 dias', () => {
    expect(issues('losses', {})).toEqual(['from: Informe o início do período', 'to: Informe o fim do período']);
    expect(issues('losses', { from: '2026-11-30', to: '2026-11-01' })).toEqual([
      'to: O fim do período vem antes do início',
    ]);
    expect(issues('losses', { from: '2025-10-31', to: '2026-11-01' })).toEqual([
      'to: Escolha um período de até 366 dias',
    ]);
    expect(issues('losses', { from: '2025-11-01', to: '2026-11-01' })).toEqual([]);
  });

  it('a validade é uma foto de agora e recusa o período', () => {
    expect(issues('expiry', {})).toEqual([]);
    expect(issues('expiry', { from: '2026-11-01' })).toEqual([
      'from: Este relatório mostra a situação de agora, sem período',
    ]);
  });

  it('(0.64.0) o estoque em uma data pede só a data, e a consulta resolvida repete a data nos dois campos', () => {
    expect(issues('stock-position', {})).toEqual(['to: Informe a data']);
    expect(issues('stock-position', { from: '2026-12-01', to: '2026-12-31' })).toEqual([
      'from: Este relatório usa uma data só',
    ]);
    expect(reportQuerySchema('stock-position').parse({ to: '2026-12-31' })).toMatchObject({
      from: '2026-12-31',
      to: '2026-12-31',
      groupBy: 'lot',
    });
  });

  it('o relatório de uma unidade exige exatamente uma', () => {
    const period = { from: '2026-11-01', to: '2026-11-30' };
    expect(issues('packages', period)).toEqual(['unitIds: Selecione uma unidade']);
    expect(issues('packages', { ...period, unitIds: `${U1},${U2}` })).toEqual(['unitIds: Selecione uma unidade']);
    expect(issues('packages', { ...period, unitIds: U1 })).toEqual([]);
  });

  it('recusa unidade repetida ou inválida', () => {
    const period = { from: '2026-11-01', to: '2026-11-30' };
    expect(issues('applied-doses', { ...period, unitIds: `${U1},${U1}` })).toEqual(['unitIds: Unidade repetida']);
    expect(issues('applied-doses', { ...period, unitIds: 'network' })).toEqual(['unitIds.0: Unidade inválida']);
  });

  it('recusa o agrupamento, o filtro e a comparação que o relatório não aceita', () => {
    const period = { from: '2026-11-01', to: '2026-11-30' };
    expect(issues('stock-movement', { ...period, groupBy: 'day' })).toEqual([
      'groupBy: Agrupamento não disponível neste relatório',
    ]);
    expect(issues('appointments', { ...period, vaccineId: V })).toEqual([
      'vaccineId: Filtro não disponível neste relatório',
    ]);
    expect(issues('stock-movement', { ...period, compare: 'previous_period' })).toEqual([
      'compare: Este relatório não tem comparação',
    ]);
  });

  it('a comparação não vale com agrupamento de tempo (nem pelo padrão)', () => {
    const period = { from: '2026-11-01', to: '2026-11-30', compare: 'previous_year' };
    expect(REPORT_TIME_GROUPS).toContain(REPORT_CATALOG.appointments.groups[0]);
    expect(issues('appointments', period)).toEqual([
      'compare: A comparação vale para os agrupamentos que não são de tempo',
    ]);
    expect(issues('appointments', { ...period, groupBy: 'unit' })).toEqual([]);
    expect(issues('applied-doses', { ...period, groupBy: 'month' })).toEqual([
      'compare: A comparação vale para os agrupamentos que não são de tempo',
    ]);
  });

  it('as regras valem também sobre a consulta já validada pelo esquema genérico (API em dois passos)', () => {
    const generic = ReportQuerySchema.parse({ unitIds: U1.toUpperCase(), from: '2026-11-01', to: '2026-11-30' });
    expect(generic.unitIds).toEqual([U1]);
    const ok = applyReportQueryRules('losses', { ...generic, lossReason: 'broken' });
    expect(ok).toEqual({
      success: true,
      data: {
        unitIds: [U1],
        from: '2026-11-01',
        to: '2026-11-30',
        groupBy: 'reason',
        compare: 'none',
        vaccineId: null,
        packageId: null,
        lossReason: 'broken',
      },
    });
    expect(applyReportQueryRules('expiry', generic)).toEqual({
      success: false,
      issues: [
        { path: ['from'], message: 'Este relatório mostra a situação de agora, sem período' },
        { path: ['to'], message: 'Este relatório mostra a situação de agora, sem período' },
      ],
    });
  });
});

const table = (over: Partial<ReportTable> = {}): ReportTable => ({
  code: 'applied-doses',
  title: 'Doses aplicadas',
  generatedAt: '2026-11-28T17:30:00.000Z',
  query: {
    unitIds: [U1],
    from: '2026-11-01',
    to: '2026-11-30',
    groupBy: 'vaccine',
    compare: 'previous_period',
    comparedFrom: '2026-10-02',
    comparedTo: '2026-10-31',
    vaccineId: null,
    packageId: null,
    lossReason: null,
  },
  units: [{ id: U1, name: 'Serraria' }],
  columns: reportColumns('applied-doses', 'vaccine', 'previous_period'),
  rows: [
    {
      key: 'v1',
      values: { vaccine: 'Gripe; tetra', applied: 120, appliedPrevious: 100, appliedVariation: 20, reversed: 2 },
    },
    { key: 'v2', values: { vaccine: '=HPV "9"', applied: 3, appliedPrevious: 0, appliedVariation: null, reversed: 0 } },
  ],
  totals: { vaccine: null, applied: 123, appliedPrevious: 100, appliedVariation: 23, reversed: 2 },
  notes: ['Estornadas: aplicadas no período e estornadas depois.'],
  truncated: false,
  ...over,
});

describe('M12: envelope', () => {
  it('aceita a tabela que bate com as colunas', () => {
    expect(ReportTableSchema.safeParse(table()).success).toBe(true);
  });

  it('recusa coluna sem valor, coluna desconhecida, tipo errado e linha repetida', () => {
    const base = table();
    const missing = table({
      rows: [{ key: 'v1', values: { vaccine: 'Gripe', applied: 1, appliedPrevious: 1, appliedVariation: 0 } }],
    });
    const unknown = table({ rows: [{ key: 'v1', values: { ...base.rows[0]!.values, patient: 'Ana' } }] });
    const wrongType = table({ rows: [{ key: 'v1', values: { ...base.rows[0]!.values, applied: -1 } }] });
    const duplicated = table({ rows: [base.rows[0]!, base.rows[0]!] });
    const message = (t: ReportTable) =>
      ReportTableSchema.safeParse(t).error?.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    expect(message(missing)).toEqual(['rows.0.values.reversed: Coluna sem valor']);
    expect(message(unknown)).toEqual(['rows.0.values.patient: Coluna desconhecida']);
    expect(message(wrongType)).toEqual(['rows.0.values.applied: Valor fora do tipo integer']);
    expect(message(duplicated)).toEqual(['rows: Linha repetida']);
  });

  it('confere cada tipo de célula', () => {
    expect(reportCellMatches('money', '1234.50')).toBe(true);
    expect(reportCellMatches('money', '-1.00')).toBe(false);
    expect(reportCellMatches('signed_money', '-1.00')).toBe(true);
    expect(reportCellMatches('money', 12.5)).toBe(false);
    expect(reportCellMatches('percent', 12.5)).toBe(true);
    expect(reportCellMatches('percent', 12.55)).toBe(false);
    expect(reportCellMatches('signed_integer', -3)).toBe(true);
    expect(reportCellMatches('integer', 1.5)).toBe(false);
    expect(reportCellMatches('date', '2026-11-31')).toBe(true);
    expect(reportCellMatches('date', '2026-13-01')).toBe(false);
    expect(reportCellMatches('month', '2026-11')).toBe(true);
    expect(reportCellMatches('datetime', '2026-11-28T10:00:00Z')).toBe(true);
    expect(reportCellMatches('text', null)).toBe(true);
  });
});

describe('M12: CSV (RL2)', () => {
  const csv = reportToCsv(table(), { timeZone: 'America/Maceio', generatedBy: 'Gerente Teste' });
  const lines = csv.slice(1).split('\r\n');

  it('começa com o BOM e termina com CRLF', () => {
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('tem o cabeçalho com os filtros e a hora no fuso da unidade', () => {
    expect(lines.slice(0, 8)).toEqual([
      'Relatório;Doses aplicadas',
      'Unidades;Serraria',
      'Período;01/11/2026 a 30/11/2026',
      'Agrupamento;Por vacina',
      'Comparação;Período anterior (02/10/2026 a 31/10/2026)',
      'Gerado em;28/11/2026 14:30',
      'Gerado por;Gerente Teste',
      '',
    ]);
  });

  it('tem a tabela com aspas, proteção contra fórmula, vírgula decimal, totais e observações', () => {
    expect(lines.slice(8)).toEqual([
      'Vacina;Aplicadas;Aplicadas (comparado);Aplicadas: variação (%);Estornadas',
      '"Gripe; tetra";120;100;20,0;2',
      `"'=HPV ""9""";3;0;;0`,
      'Total;123;100;23,0;2',
      '',
      'Observação;Estornadas: aplicadas no período e estornadas depois.',
      '',
    ]);
  });

  it('formata dinheiro, datas e mês e avisa o corte', () => {
    const money = reportToCsv(
      {
        ...table(),
        code: 'losses',
        query: { ...table().query, groupBy: 'month', compare: 'none', comparedFrom: null, comparedTo: null },
        columns: reportColumns('losses', 'month'),
        rows: [
          { key: '2026-11', values: { month: '2026-11', approvedDoses: 4, approvedCost: '1234.56', pendingDoses: 1 } },
        ],
        totals: null,
        notes: [],
        truncated: true,
      },
      { timeZone: 'America/Sao_Paulo' },
    );
    expect(money).toContain('\r\n11/2026;4;1234,56;1\r\n');
    expect(money).toContain(`Relatório cortado em ${REPORT_MAX_ROWS} linhas.`);
    expect(money).not.toContain('Gerado por');
    expect(money).not.toContain('Comparação');
  });

  it('protege todo texto que começa como fórmula', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r'])
      expect(reportCsvText(`${start}1+1`).includes(`'${start}`)).toBe(true);
    expect(reportCsvText('Gripe')).toBe('Gripe');
  });

  it('o nome do arquivo não traz dado pessoal', () => {
    expect(reportFileName(table())).toBe('doses-aplicadas_2026-11-01_2026-11-30.csv');
    expect(reportFileName({ ...table(), code: 'expiry', query: { ...table().query, from: null, to: null } })).toBe(
      'validade_2026-11-28.csv',
    );
  });
});

describe('M12: permissão, auditoria e problema', () => {
  it('reports.export é sensível (MFA), de unidade e do módulo de relatórios (RL3)', () => {
    const entry = PERMISSION_CATALOG.find((p) => p.code === 'reports.export');
    expect(entry).toMatchObject({ module: 'reports', sensitive: true, networkOnly: false });
    expect(SENSITIVE_PERMISSION_CODES).toContain('reports.export');
    expect(PERMISSION_CATALOG.find((p) => p.code === 'reports.read')?.sensitive).toBe(false);
  });

  it('a exportação é auditada como report.exported, com rótulo', () => {
    expect(AUDIT_ACTIONS).toContain('report.exported');
    expect(AUDIT_ACTION_LABELS['report.exported']).toBe('Relatório exportado');
    expect(AUDIT_ENTITY_TYPES).toContain('report');
  });

  it('o limite de exportações responde 429', () => {
    expect(PROBLEM_CODES.find((p) => p.code === 'report.export_limit_reached')?.status).toBe(429);
  });
});

describe('0.21.0: cartão CNPJ, endereço da unidade e o relatório cadastral', () => {
  it('o cadastral por CNPJ e por unidade tem as colunas do cartão, sem sócios', () => {
    expect(reportColumns('registry', 'legal_entity').map((c) => c.key)).toEqual([
      'cnpj',
      'corporateName',
      'tradeName',
      'address',
      'mainCnae',
      'secondaryCnaes',
      'receitaStatus',
      'receitaStatusDate',
      'openedOn',
      'legalNature',
      'size',
      'checkedAt',
      'units',
    ]);
    expect(reportColumns('registry', 'unit').map((c) => c.key)).toEqual([
      'unit',
      'code',
      'cnpj',
      'address',
      'cnes',
      'status',
    ]);
    expect(reportQuerySchema('registry').safeParse({ from: '2026-11-01' }).success).toBe(false);
  });

  it('formata o CNAE como no cartão', () => {
    expect(formatCnae('8630506')).toBe('8630-5/06');
  });

  it('o endereço da unidade: CEP com hífen vira dígitos, vazio vira nulo, e a alteração aceita só um campo', () => {
    const base = {
      legalEntityId: U1,
      name: 'Unidade Teste',
      code: 'tst-01',
      city: 'Maceió',
      uf: 'AL',
      timezone: 'America/Maceio',
    };
    expect(
      CreateUnitRequestSchema.parse({ ...base, postalCode: '57073-470', street: 'R Exemplo', complement: '' }),
    ).toMatchObject({ postalCode: '57073470', street: 'R Exemplo', complement: null, number: null, district: null });
    expect(CreateUnitRequestSchema.safeParse({ ...base, postalCode: '5707' }).success).toBe(false);
    expect(UpdateUnitRequestSchema.parse({ district: 'Ponta Verde' })).toEqual({ district: 'Ponta Verde' });
  });

  it('o CNPJ traz o cartão da última consulta (ou nulo), com a fonte', () => {
    const receita = {
      address: {
        postalCode: '57073470',
        street: 'R Exemplo',
        number: '10',
        complement: null,
        district: 'Centro',
        city: 'Maceió',
        uf: 'AL',
      },
      mainCnae: { code: '8630506', description: 'Serviços de vacinação e imunização humana' },
      secondaryCnaes: [],
      status: 'ATIVA',
      statusDate: '2020-01-02',
      openedOn: '2020-01-02',
      legalNature: 'Sociedade Empresária Limitada',
      size: 'MICRO EMPRESA',
      corporateName: 'EMPRESA EXEMPLO LTDA',
      tradeName: null,
      checkedAt: '2026-11-28T12:00:00.000Z',
      source: 'simulated',
    };
    expect(LegalEntityReceitaSchema.safeParse(receita).success).toBe(true);
    expect(LegalEntityReceitaSchema.safeParse({ ...receita, source: 'serpro' }).success).toBe(false);
    expect(CNPJ_LOOKUP_SOURCE_LABELS.simulated).toContain('simulada');
  });

  it('a consulta tem auditoria e problemas próprios', () => {
    expect(AUDIT_ACTIONS).toContain('legal_entity.receita_refreshed');
    expect(PROBLEM_CODES.find((p) => p.code === 'legal_entity.receita_unavailable')?.status).toBe(503);
    expect(PROBLEM_CODES.find((p) => p.code === 'legal_entity.receita_not_found')?.status).toBe(422);
  });
});
