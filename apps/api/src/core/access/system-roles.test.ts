import { isNetworkOnlyPermission, PERMISSION_CATALOG } from '@sl/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { mfaBySensitiveRoleEnabled, requiresMfa, SYSTEM_ROLES, systemRolePermissions } from './system-roles.js';

const byKey = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, systemRolePermissions(r)]));
const sorted = (codes: string[]) => [...codes].sort();

const READS_BY_UNIT = [
  'applications.read',
  'appointments.read',
  'companies.read',
  'crm.read',
  'finance.read',
  'fiscal.read',
  'packages.read',
  'patients.read',
  'purchases.read',
  'reports.read',
  'sales.read',
  'stock.read',
  // ADR-0045 (0.50.0): custos, preços e margens do estoque.
  'stock.costs.read',
  'suppliers.read',
];

/** M02 (decisão 5): Recepção e Gerente cadastram e mostram o CPF completo; o Auditor só lê. */
const PATIENT_WRITES = ['patients.identifiers.reveal', 'patients.write'];
/** M03/M04 (2.3): o dia a dia do estoque (Aplicador e Gerente). */
const STOCK_DAILY = [
  'stock.block',
  'stock.count',
  'stock.loss',
  'stock.receive',
  'stock.temperature.record',
  // M10a (ADR-0024): enviar e receber transferências.
  'stock.transfer',
];
/** M03/M04 (2.3): o que só o Gerente tem na unidade (qualidade, ajustes, mínimos e equipamentos, compras). */
const MANAGER_SUPPLIES = [
  ...STOCK_DAILY,
  'stock.adjust',
  'stock.quality.release',
  'stock.settings.manage',
  // M10a: pedir a outra unidade e resolver a diferença (sensível).
  'stock.transfer.request',
  'stock.transfer.resolve',
  'purchases.approve',
  'purchases.write',
];
/** M05 (2.3): vender, operar o caixa (Recepção, Caixa e Gerente) e aprovar (só o Gerente na unidade). */
const SALES_DAILY = ['sales.cash.operate', 'sales.write'];

describe('papéis do sistema (M01, seção 2.3)', () => {
  it('são 7, com chaves e nomes únicos', () => {
    expect(SYSTEM_ROLES).toHaveLength(7);
    expect(new Set(SYSTEM_ROLES.map((r) => r.key)).size).toBe(7);
    expect(new Set(SYSTEM_ROLES.map((r) => r.name.toLowerCase())).size).toBe(7);
  });

  it('permissões padrão com o catálogo atual', () => {
    expect(byKey.network_admin).toEqual(sorted(PERMISSION_CATALOG.map((p) => p.code)));
    expect(byKey.unit_manager).toEqual(
      sorted([
        'dashboard.view',
        // C-24 (0.29.0, decisão 39): o painel gerencial das unidades do vínculo (sensível; o Gerente já exige MFA).
        'dashboard.management.read',
        'admin.users.manage',
        ...READS_BY_UNIT,
        ...PATIENT_WRITES,
        ...MANAGER_SUPPLIES,
        ...SALES_DAILY,
        'sales.approve',
        // M08 (0.8.0): aplicar e aprovar o estorno de outra pessoa.
        'applications.write',
        'applications.reverse',
        // M13 (0.11.0): reenviar e cancelar as notas da unidade.
        'fiscal.write',
        // M11 modo A (0.12.0, C11): registrar o contato da lista do CRM.
        'crm.contact',
        // C-23 (0.23.0): anular o registro de contato de outra pessoa ou depois de 24 horas (sensível).
        'crm.void',
        // M07a (0.13.0, AG6): agendar e cuidar da grade da unidade.
        'appointments.manage',
        'appointments.settings',
        // M07c (0.49.0, ADR-0044): conduzir a fila e autorizar o encaixe extraordinário.
        'appointments.attend',
        'appointments.fit_in_extra',
        // M12 (0.20.0, RL3): exportar os relatórios das próprias unidades.
        'reports.export',
      ]),
    );
    expect(byKey.finance).toEqual(
      sorted([
        'dashboard.view',
        // C-24 (0.29.0, decisão 39): o painel gerencial da rede e de cada unidade.
        'dashboard.management.read',
        'finance.read',
        'finance.write',
        'finance.approve',
        'finance.settings.manage',
        // M10c (0.33.0, ADR-0030): fechar o acerto mensal entre CNPJs (pela regra do módulo).
        'finance.intercompany.close',
        'reports.read',
        'reports.export',
        'stock.read',
        'stock.costs.read',
        'purchases.read',
        'purchases.approve',
        'suppliers.read',
        'suppliers.manage',
        // Etapa 4b (decisão 8): empresas clientes e contratos.
        'companies.read',
        'companies.manage',
        // M13 (0.11.0): notas fiscais e a configuração de cada CNPJ.
        'fiscal.read',
        'fiscal.write',
        'fiscal.settings.manage',
        // M13 (0.32.0, ADR-0032): a exportação contábil mensal de cada CNPJ.
        'fiscal.export',
        // ADR-0057 (0.76.0): a apuração de CBS e IBS da empresa.
        'fiscal.assessment.read',
        'fiscal.assessment.manage',
        // ADR-0056 (0.75.0): o Contábil da rede; fechar e reabrir o mês também é do Financeiro.
        'accounting.read',
        'accounting.manage',
        'accounting.close',
      ]),
    );
    expect(byKey.reception).toEqual(
      sorted([
        'appointments.read',
        'dashboard.view',
        'patients.read',
        'sales.read',
        ...PATIENT_WRITES,
        ...SALES_DAILY,
        // M11 modo A (0.12.0, C11): a lista de contatos do CRM.
        'crm.read',
        'crm.contact',
        // M07a (0.13.0, AG6): agenda, remarca, cancela, chegada, falta e contato; a grade, não.
        'appointments.manage',
        // M07c (0.49.0, ADR-0044): conduz a fila; o encaixe extraordinário, não.
        'appointments.attend',
        // M09 (0.14.0, ADR-0016): consulta os pacotes para vender; gerir o catálogo é do Administrador.
        'packages.read',
      ]),
    );
    expect(byKey.cashier).toEqual(
      sorted(['dashboard.view', 'patients.read', 'sales.read', ...SALES_DAILY, 'packages.read']),
    );
    expect(byKey.vaccinator).toEqual(
      sorted([
        'applications.read',
        'applications.write',
        'appointments.read',
        // M07c (0.49.0, ADR-0044): chama, inicia e conclui o atendimento da fila.
        'appointments.attend',
        'dashboard.view',
        'stock.read',
        ...STOCK_DAILY,
      ]),
    );
    // ADR-0056 e ADR-0057: o Auditor lê a apuração e o Contábil da rede, sem gravar nem exportar.
    expect(byKey.auditor).toEqual(
      sorted(['dashboard.view', 'admin.audit.read', 'accounting.read', 'fiscal.assessment.read', ...READS_BY_UNIT]),
    );
  });

  it('ADR-0052: cada papel tem, em cada módulo, só o nível decidido', () => {
    // '—' não vê o módulo; 'lê' só consulta; 'age' tem também alguma escrita. Módulo novo no catálogo quebra o teste até
    // alguém decidir o nível de cada papel.
    const level = (key: string, module: string) => {
      const codes = PERMISSION_CATALOG.filter((p) => p.module === module && byKey[key]?.includes(p.code));
      if (codes.length === 0) return '—';
      return codes.every((p) => p.code.endsWith('.read') || p.code === 'dashboard.view') ? 'lê' : 'age';
    };
    const modules = [...new Set(PERMISSION_CATALOG.map((p) => p.module))];
    const matrix = Object.fromEntries(modules.map((m) => [m, SYSTEM_ROLES.map((r) => level(r.key, m)).join(' ')]));
    expect(SYSTEM_ROLES.map((r) => r.key)).toEqual([
      'network_admin',
      'unit_manager',
      'finance',
      'reception',
      'cashier',
      'vaccinator',
      'auditor',
    ]);
    expect(matrix).toEqual({
      core: 'lê lê lê lê lê lê lê',
      dashboard: 'lê lê lê — — — —',
      patients: 'age age — age lê — lê',
      appointments: 'age age — age — age lê',
      applications: 'age age — — — age lê',
      sales: 'age age — age age — lê',
      packages: 'age lê — lê lê — lê',
      crm: 'age age — age — — lê',
      stock: 'age age lê — — age lê',
      purchases: 'age age age — — — lê',
      suppliers: 'age lê age — — — lê',
      companies: 'age lê age — — — lê',
      finance: 'age lê age — — — lê',
      fiscal: 'age age age — — — lê',
      accounting: 'age — age — — — lê',
      reports: 'age age age — — — lê',
      admin: 'age age — — — — lê',
    });
  });

  it('ADR-0052: no Financeiro e no Fiscal, o Gerente consulta a unidade e cuida das notas dela, sem nada da rede', () => {
    const manager = byKey.unit_manager ?? [];
    expect(manager.filter((c) => c.startsWith('finance.'))).toEqual(['finance.read']);
    expect(manager.filter((c) => c.startsWith('fiscal.'))).toEqual(['fiscal.read', 'fiscal.write']);
    expect(manager.filter((c) => isNetworkOnlyPermission(c))).toEqual([]);
  });

  it('ADR-0052: leitura de módulo novo não chega ao Gerente sozinha, nem se nascer sem a marca de rede', () => {
    const manager = SYSTEM_ROLES.find((r) => r.key === 'unit_manager')!;
    for (const networkOnly of [true, false]) {
      const entry = { code: 'accounting.read', module: 'accounting', sensitive: true, networkOnly };
      expect(systemRolePermissions(manager, [...PERMISSION_CATALOG, entry])).toEqual(byKey.unit_manager);
    }
  });

  it('escopos: administrador, financeiro e auditor de rede; os demais de unidade', () => {
    const scopes = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, r.scope]));
    expect(scopes).toEqual({
      network_admin: 'network',
      unit_manager: 'unit',
      finance: 'network',
      reception: 'unit',
      cashier: 'unit',
      vaccinator: 'unit',
      auditor: 'network',
    });
  });

  it('papel de unidade nunca recebe permissão só de rede, mesmo que a regra a selecione', () => {
    for (const role of SYSTEM_ROLES.filter((r) => r.scope === 'unit')) {
      const codes = systemRolePermissions({ ...role, select: () => true });
      expect(
        codes.some((c) => isNetworkOnlyPermission(c)),
        role.key,
      ).toBe(false);
    }
  });

  it('ADR-0036: a lista completa de pacientes nasce só com o Administrador da rede', () => {
    const holders = SYSTEM_ROLES.filter((r) => systemRolePermissions(r).includes('patients.list')).map((r) => r.key);
    expect(holders).toEqual(['network_admin']);
  });

  it('Gerente contém a Recepção (contenção do M01, 3.6): continua criando e gerindo recepcionistas', () => {
    const manager = new Set(byKey.unit_manager);
    expect(byKey.reception?.filter((code) => !manager.has(code))).toEqual([]);
  });

  it('Gerente contém o Caixa (contenção do M01, 3.6): continua criando e gerindo caixas', () => {
    const manager = new Set(byKey.unit_manager);
    expect(byKey.cashier?.filter((code) => !manager.has(code))).toEqual([]);
  });

  it('M05: aprovar vendas fica com o Gerente; preços e a aprovação do financeiro, só na rede', () => {
    const holders = (code: string) => SYSTEM_ROLES.filter((r) => byKey[r.key]?.includes(code)).map((r) => r.key);
    expect(holders('sales.approve')).toEqual(['network_admin', 'unit_manager']);
    // M12 (RL3): exportar relatórios; o Auditor só vê.
    expect(holders('reports.export')).toEqual(['network_admin', 'unit_manager', 'finance']);
    // M13 (ADR-0032): o pacote do contador, só de rede (o Gerente e o Auditor ficam de fora).
    expect(holders('fiscal.export')).toEqual(['network_admin', 'finance']);
    // ADR-0033: importar planilhas de pacientes e fornecedores, só o Administrador da rede.
    expect(holders('admin.data.import')).toEqual(['network_admin']);
    expect(holders('reports.read')).toEqual(['network_admin', 'unit_manager', 'finance', 'auditor']);
    expect(holders('sales.prices.manage')).toEqual(['network_admin']);
    expect(holders('finance.approve')).toEqual(['network_admin', 'finance']);
    expect(holders('finance.write')).toEqual(['network_admin', 'finance']);
    // Etapa 4b (decisão 8): empresas e contratos geridos pelo Administrador e pelo Financeiro.
    expect(holders('companies.manage')).toEqual(['network_admin', 'finance']);
    // Recepção e Caixa sem MFA: nunca recebem permissão sensível (aprovar fica com quem tem MFA).
    for (const key of ['reception', 'cashier']) expect(requiresMfa(byKey[key] ?? []), key).toBe(false);
  });

  it('Gerente contém o Aplicador (contenção do M01, 3.6): continua criando e gerindo aplicadores', () => {
    const manager = new Set(byKey.unit_manager);
    expect(byKey.vaccinator?.filter((code) => !manager.has(code))).toEqual([]);
  });

  it('quem cria pedido na rede não é o Financeiro (quem pede não aprova); catálogo e recolhimento só no Administrador', () => {
    expect(byKey.finance).not.toContain('purchases.write');
    for (const code of ['stock.catalog.manage', 'stock.recall.manage']) {
      const holders = SYSTEM_ROLES.filter((r) => byKey[r.key]?.includes(code)).map((r) => r.key);
      expect(holders, code).toEqual(['network_admin']);
    }
  });

  it('MFA obrigatório para administrador, gerente, financeiro e auditor; opcional para os demais', () => {
    const mfa = SYSTEM_ROLES.filter((r) => requiresMfa(systemRolePermissions(r))).map((r) => r.key);
    expect(mfa.sort()).toEqual(['auditor', 'finance', 'network_admin', 'unit_manager']);
  });

  it('permissão sensível nova em módulo de recepção/caixa/aplicador não entra nesses papéis', () => {
    const catalog = [
      ...PERMISSION_CATALOG,
      { code: 'sales.refund', module: 'sales', sensitive: true, networkOnly: false },
      { code: 'patients.merge', module: 'patients', sensitive: false, networkOnly: false },
    ];
    const reception = SYSTEM_ROLES.find((r) => r.key === 'reception')!;
    const cashier = SYSTEM_ROLES.find((r) => r.key === 'cashier')!;
    expect(systemRolePermissions(reception, catalog)).toContain('patients.merge');
    expect(systemRolePermissions(reception, catalog)).not.toContain('sales.refund');
    expect(systemRolePermissions(cashier, catalog)).not.toContain('sales.refund');
  });
});

describe('exigência de MFA por papel sensível (MFA_SENSITIVE_ROLES)', () => {
  const original = process.env.MFA_SENSITIVE_ROLES;
  afterEach(() => {
    if (original === undefined) delete process.env.MFA_SENSITIVE_ROLES;
    else process.env.MFA_SENSITIVE_ROLES = original;
  });

  it('ligada por padrão: o administrador da rede exige MFA', () => {
    delete process.env.MFA_SENSITIVE_ROLES;
    expect(mfaBySensitiveRoleEnabled()).toBe(true);
    expect(requiresMfa(byKey.network_admin ?? [])).toBe(true);
  });

  it('"off" (sem diferenciar maiúsculas nem espaços) desliga a exigência de todos os papéis', () => {
    process.env.MFA_SENSITIVE_ROLES = ' OFF ';
    expect(mfaBySensitiveRoleEnabled()).toBe(false);
    for (const role of SYSTEM_ROLES) expect(requiresMfa(systemRolePermissions(role)), role.key).toBe(false);
  });

  it('qualquer outro valor mantém a exigência (falha para o lado seguro)', () => {
    process.env.MFA_SENSITIVE_ROLES = 'desligado';
    expect(requiresMfa(byKey.network_admin ?? [])).toBe(true);
  });
});
