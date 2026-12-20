/**
 * Catálogo de permissões do sistema (fonte única: a API semeia o banco a partir daqui).
 *
 * Regra: a autorização real é SEMPRE verificada no backend. No frontend estes
 * códigos servem apenas para UX (ocultar itens de menu e ações indisponíveis).
 *
 * - `sensitive: true` marca permissões cujo papel exige MFA.
 * - `networkOnly: true` marca permissões que agem sobre o tenant inteiro (CNPJs e unidades,
 *   papéis, auditoria, configurações). Só papéis de REDE podem tê-las, e no backend elas só
 *   contam a partir de um vínculo de rede — num vínculo de unidade são ignoradas.
 *   `admin.users.manage` NÃO é só de rede: o Gerente de unidade a recebe na própria unidade.
 */
export const PERMISSION_CATALOG = [
  { code: 'dashboard.view', module: 'core', sensitive: false, networkOnly: false, description: 'Ver o painel inicial' },
  // (0.29.0, C-24, decisão 39) O painel gerencial: somas, contagens e médias, sem pessoa. Sensível (MFA): o Administrador e o
  // Financeiro de rede (a rede e cada unidade) e o Gerente (as unidades do vínculo).
  {
    code: 'dashboard.management.read',
    module: 'dashboard',
    sensitive: true,
    networkOnly: false,
    description: 'Ver o painel gerencial (receita, custo, despesas, resultado, vendas, estoque e inadimplência)',
  },
  {
    code: 'patients.read',
    module: 'patients',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar pacientes',
  },
  {
    code: 'patients.write',
    module: 'patients',
    sensitive: false,
    networkOnly: false,
    description: 'Cadastrar e editar pacientes, responsáveis e consentimentos',
  },
  {
    code: 'patients.identifiers.reveal',
    module: 'patients',
    sensitive: false,
    networkOnly: false,
    description: 'Mostrar CPF, CNS e documento estrangeiro completos',
  },
  {
    // ADR-0036 (0.38.0): revê a decisão 7 do M02 para quem tiver esta permissão. Por padrão, só o Administrador.
    code: 'patients.list',
    module: 'patients',
    sensitive: false,
    networkOnly: false,
    description: 'Ver a lista completa de pacientes da rede',
  },
  {
    code: 'appointments.read',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar agendamentos',
  },
  // M07a (0.13.0, ADR-0018; AG6): Recepção e Gerente agendam; só o Gerente cuida da grade. Não sensíveis: a
  // Recepção, de MFA opcional, trabalha a agenda.
  {
    code: 'appointments.manage',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Agendar, remarcar e cancelar, registrar a chegada, a falta e o contato da confirmação',
  },
  {
    code: 'appointments.settings',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Configurar as exceções da agenda da unidade (horário próprio, vagas e fechamentos)',
  },
  // M07c (0.49.0, ADR-0044): a fila de atendimento e o encaixe extraordinário.
  {
    code: 'appointments.attend',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Iniciar e concluir o atendimento na fila e registrar a saída antes do atendimento',
  },
  {
    code: 'appointments.fit_in_extra',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Autorizar encaixe extraordinário (fora dos horários livres)',
  },
  {
    code: 'applications.read',
    module: 'applications',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar aplicações',
  },
  // M08 (0.8.0, Etapa 5; ADR-0013).
  {
    code: 'applications.write',
    module: 'applications',
    sensitive: false,
    networkOnly: false,
    description: 'Fazer a triagem e registrar aplicações de vacina',
  },
  {
    code: 'applications.reverse',
    module: 'applications',
    sensitive: true,
    networkOnly: false,
    description: 'Estornar aplicação registrada por outra pessoa (com motivo)',
  },
  {
    code: 'applications.configure',
    module: 'applications',
    sensitive: false,
    networkOnly: true,
    description: 'Configurar a triagem pré-vacinal e os esquemas de dose da rede',
  },
  // M13 (0.11.0, ADR-0015); `fiscal.read` já existia (M01), abaixo.
  {
    code: 'fiscal.write',
    module: 'fiscal',
    sensitive: true,
    networkOnly: false,
    description: 'Emitir, reenviar e cancelar notas fiscais da unidade',
  },
  {
    code: 'fiscal.settings.manage',
    module: 'fiscal',
    sensitive: true,
    networkOnly: true,
    description: 'Configurar a emissão fiscal de cada CNPJ',
  },
  // M13 (0.32.0, ADR-0032, F6): o pacote mensal do contador por CNPJ (CSV dos lançamentos e XML das notas). Só de
  // rede (junta as unidades do CNPJ e os saldos de banco) e sensível (MFA): traz o CPF do tomador.
  {
    code: 'fiscal.export',
    module: 'fiscal',
    sensitive: true,
    networkOnly: true,
    description: 'Exportar para o contador os lançamentos e os XML do mês de cada CNPJ',
  },
  // (0.76.0, ADR-0057 §8) Apuração de CBS e IBS: junta os CNPJs da empresa, por isso só de rede e com MFA. O Administrador e o
  // Financeiro recebem as duas; o Auditor, a leitura; o Gerente de unidade, nenhuma.
  {
    code: 'fiscal.assessment.read',
    module: 'fiscal',
    sensitive: true,
    networkOnly: true,
    description: 'Consultar a apuração mensal de CBS e IBS da empresa',
  },
  {
    code: 'fiscal.assessment.manage',
    module: 'fiscal',
    sensitive: true,
    networkOnly: true,
    description: 'Ajustar, fechar e reabrir a apuração mensal de CBS e IBS',
  },
  {
    code: 'sales.read',
    module: 'sales',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar vendas e caixa',
  },
  // M05 (0.5.0, Etapa 4a). Escrever ou aprovar num módulo exige a leitura dele (regra 0.3.3).
  {
    code: 'sales.write',
    module: 'sales',
    sensitive: false,
    networkOnly: false,
    description: 'Vender, receber no próprio caixa, trocar itens e pedir desconto, correção e cancelamento',
  },
  {
    code: 'sales.cash.operate',
    module: 'sales',
    sensitive: false,
    networkOnly: false,
    description: 'Abrir e fechar o próprio caixa, sangria, suprimento e despesa do caixa',
  },
  {
    code: 'sales.approve',
    module: 'sales',
    sensitive: true,
    networkOnly: false,
    description: 'Aprovar descontos, cortesias, correções e cancelamentos, e conferir os caixas da unidade',
  },
  {
    code: 'sales.prices.manage',
    module: 'sales',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar serviços vendáveis e a tabela de preços',
  },
  {
    code: 'packages.read',
    module: 'packages',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar pacotes',
  },
  // M09 Pacotes (0.14.0, ADR-0016): catálogo, composição e termo do pacote são da rede.
  {
    code: 'packages.manage',
    module: 'packages',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar o catálogo de pacotes e o termo do pacote',
  },
  // M11 modo A (0.12.0, ADR-0017): lista de contatos da recepção. Não sensíveis por decisão (C11): a Recepção,
  // de MFA opcional, trabalha a lista, que só mostra as doses a tomar (sem histórico, sem CPF).
  {
    code: 'crm.read',
    module: 'crm',
    sensitive: false,
    networkOnly: false,
    description: 'Ver a lista de contatos do CRM (doses compradas e oportunidades) e o histórico de contatos',
  },
  {
    code: 'crm.contact',
    module: 'crm',
    sensitive: false,
    networkOnly: false,
    description: 'Registrar o contato com a pessoa da lista do CRM',
  },
  // (0.23.0, C-23) Anular o registro de contato de outra pessoa, ou passadas 24 horas (o autor anula o próprio antes).
  // Sensível: fica com o Gerente e o Administrador; a Recepção (sem MFA obrigatório) anula só o próprio, no prazo.
  {
    code: 'crm.void',
    module: 'crm',
    sensitive: true,
    networkOnly: false,
    description: 'Anular o registro de contato do CRM de outra pessoa ou depois de 24 horas',
  },
  {
    code: 'stock.read',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar estoque de vacinas',
  },
  // 0.50.0 (ADR-0045): custos, preços e margens do estoque ficam fora da leitura comum (seção 46 do pedido de 08/12/2026:
  // o funcionário operacional não precisa vê-los). Sem ela, a central do estoque mostra só as quantidades.
  {
    code: 'stock.costs.read',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Ver custos, preços e margens do estoque',
  },
  // M03/M04 (0.4.0). Escrever ou aprovar num módulo exige a leitura dele (regra 0.3.3).
  {
    code: 'stock.receive',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Registrar recebimento, recusa, devolução e saldo inicial',
  },
  {
    code: 'stock.loss',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Registrar perdas (acima do limite, viram pedido de perda)',
  },
  {
    code: 'stock.block',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Bloquear e desbloquear doses (bloqueios manuais da unidade)',
  },
  {
    code: 'stock.quality.release',
    module: 'stock',
    sensitive: true,
    networkOnly: false,
    description: 'Liberar ou descartar bloqueios de qualidade (temperatura e quarentena)',
  },
  {
    code: 'stock.adjust',
    module: 'stock',
    sensitive: true,
    networkOnly: false,
    description: 'Aprovar ajustes de inventário, estornos, devoluções, perdas e saldo inicial',
  },
  {
    code: 'stock.count',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Abrir inventário e registrar contagens',
  },
  {
    code: 'stock.settings.manage',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Gerenciar estoque mínimo e equipamentos de refrigeração',
  },
  {
    code: 'stock.temperature.record',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Registrar e corrigir leituras de temperatura',
  },
  // M10a (ADR-0024): transferência entre unidades. Códigos novos entram pela regra do papel.
  {
    code: 'stock.transfer',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Enviar e receber transferências de vacinas entre unidades (contagem cega no recebimento)',
  },
  {
    code: 'stock.transfer.request',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Pedir vacinas a outra unidade e recusar os pedidos recebidos',
  },
  {
    code: 'stock.transfer.resolve',
    module: 'stock',
    sensitive: true,
    networkOnly: false,
    description: 'Resolver a diferença de uma transferência (perda em trânsito, encontrada ou ficou na origem)',
  },
  {
    code: 'stock.recall.manage',
    module: 'stock',
    sensitive: true,
    networkOnly: true,
    description: 'Registrar recolhimentos e bloqueios de lote na rede',
  },
  {
    code: 'stock.catalog.manage',
    module: 'stock',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar o catálogo de vacinas e apresentações',
  },
  // (0.79.0, ADR-0060 §2.9) Publicar também pede o registro profissional cadastrado.
  {
    code: 'stock.clinical.publish',
    module: 'stock',
    sensitive: true,
    networkOnly: true,
    description: 'Publicar a informação clínica das vacinas (responsável técnico)',
  },
  {
    code: 'purchases.read',
    module: 'purchases',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar compras',
  },
  {
    code: 'purchases.write',
    module: 'purchases',
    sensitive: false,
    networkOnly: false,
    description: 'Criar, editar, submeter, enviar, cancelar e encerrar pedidos de compra',
  },
  {
    code: 'purchases.approve',
    module: 'purchases',
    sensitive: true,
    networkOnly: false,
    description: 'Aprovar e rejeitar pedidos de compra de outras pessoas, dentro da alçada',
  },
  {
    code: 'suppliers.read',
    module: 'suppliers',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar fornecedores',
  },
  {
    code: 'suppliers.manage',
    module: 'suppliers',
    sensitive: false,
    networkOnly: true,
    description: 'Cadastrar e editar fornecedores',
  },
  // Empresas clientes e contratos (0.6.0, Etapa 4b).
  {
    code: 'companies.read',
    module: 'companies',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar empresas clientes (lista mínima) e os contratos das unidades',
  },
  {
    code: 'companies.manage',
    module: 'companies',
    sensitive: true,
    networkOnly: true,
    description: 'Cadastrar empresas clientes, ver o contato e gerir os contratos',
  },
  {
    code: 'finance.read',
    module: 'finance',
    sensitive: true,
    networkOnly: false,
    description: 'Consultar o financeiro',
  },
  // M06 (0.5.0, Etapa 4a).
  {
    code: 'finance.write',
    module: 'finance',
    sensitive: true,
    networkOnly: false,
    description: 'Lançar e conferir títulos, baixas, transferências e pedidos de saldo inicial',
  },
  {
    code: 'finance.approve',
    module: 'finance',
    sensitive: true,
    networkOnly: true,
    description: 'Aprovar contas a pagar, cancelamentos, estornos de baixa e saldos iniciais',
  },
  {
    code: 'finance.settings.manage',
    module: 'finance',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar contas financeiras, categorias, adquirentes e as configurações das unidades',
  },
  // M10c (0.33.0, ADR-0030): fechar o acerto mensal entre CNPJs (gera os títulos no M06). Sensível e só de rede: pela
  // regra do papel, vai ao Administrador e ao Financeiro de rede. Estornar o fechamento pede `finance.approve`.
  {
    code: 'finance.intercompany.close',
    module: 'finance',
    sensitive: true,
    networkOnly: true,
    description: 'Fechar o acerto mensal entre os CNPJs da rede',
  },
  // (0.75.0, ADR-0056) Contábil: só de rede e com MFA. Pela regra do papel, o Administrador e o Financeiro recebem as três;
  // o Auditor, a leitura; o Gerente de unidade, nenhuma.
  {
    code: 'accounting.read',
    module: 'accounting',
    sensitive: true,
    networkOnly: true,
    description: 'Consultar a DRE, o diário, o balancete e o fechamento contábil da rede',
  },
  {
    code: 'accounting.manage',
    module: 'accounting',
    sensitive: true,
    networkOnly: true,
    description: 'Alterar o plano de contas, os centros de custo e os vínculos, e conferir as perdas de vacina',
  },
  {
    code: 'accounting.close',
    module: 'accounting',
    sensitive: true,
    networkOnly: true,
    description: 'Fechar e reabrir o mês contábil da rede',
  },
  {
    code: 'reports.read',
    module: 'reports',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar relatórios',
  },
  // M12 (0.20.0, ADR-0021, RL3): exportar em CSV ou imprimir; sensível (MFA), auditado e limitado por hora.
  {
    code: 'reports.export',
    module: 'reports',
    sensitive: true,
    networkOnly: false,
    description: 'Exportar relatórios (CSV e impressão)',
  },
  {
    code: 'fiscal.read',
    module: 'fiscal',
    sensitive: true,
    networkOnly: false,
    description: 'Consultar as notas fiscais da unidade',
  },
  {
    code: 'admin.units.manage',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar CNPJs e unidades',
  },
  {
    code: 'admin.users.manage',
    module: 'admin',
    sensitive: true,
    networkOnly: false,
    description: 'Gerenciar usuários e vínculos',
  },
  {
    code: 'admin.roles.manage',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar papéis e permissões',
  },
  {
    code: 'admin.audit.read',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Consultar a auditoria',
  },
  {
    code: 'admin.settings.manage',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Gerenciar configurações de segurança',
  },
  // M15a e M15c (0.30.1, ADR-0027): pedir, baixar e confirmar a exportação completa da rede (portabilidade). Só o
  // Administrador da rede; sensível (MFA).
  {
    code: 'admin.data.export',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Pedir e baixar a exportação completa dos dados da rede',
  },
  // 0.34.0 (ADR-0033): subir as planilhas de pacientes e de fornecedores e cadastrar pela tela. Só o Administrador da
  // rede; sensível (MFA). Os pacientes também pedem `patients.write` na unidade; os fornecedores, `suppliers.manage`.
  {
    code: 'admin.data.import',
    module: 'admin',
    sensitive: true,
    networkOnly: true,
    description: 'Importar as planilhas de pacientes e de fornecedores',
  },
] as const;

export type PermissionCatalogEntry = (typeof PERMISSION_CATALOG)[number];

export const PERMISSION_CODES = PERMISSION_CATALOG.map((p) => p.code) as unknown as readonly [
  PermissionCatalogEntry['code'],
  ...PermissionCatalogEntry['code'][],
];

/** Códigos que só papéis de rede podem ter (e que só valem a partir de vínculo de rede). */
export const NETWORK_ONLY_PERMISSION_CODES: readonly PermissionCatalogEntry['code'][] = PERMISSION_CATALOG.filter(
  (p) => p.networkOnly,
).map((p) => p.code);

/** Códigos sensíveis (papel com qualquer um deles exige MFA). */
export const SENSITIVE_PERMISSION_CODES: readonly PermissionCatalogEntry['code'][] = PERMISSION_CATALOG.filter(
  (p) => p.sensitive,
).map((p) => p.code);

const NETWORK_ONLY_SET = new Set<string>(NETWORK_ONLY_PERMISSION_CODES);

export const isNetworkOnlyPermission = (code: string): boolean => NETWORK_ONLY_SET.has(code);

/**
 * Permissões de APROVAÇÃO (decisão 17 da Etapa 4, 0.5.0): controle duplo de outra pessoa. Só quem
 * gerencia usuários da rede concede um papel que tenha alguma delas, e só ele gerencia quem as tem
 * — senão o Gerente criaria um segundo usuário ("sósia") para aprovar os próprios pedidos.
 */
export const APPROVAL_PERMISSION_CODES = [
  'stock.adjust',
  'stock.quality.release',
  'purchases.approve',
  'sales.approve',
  'finance.approve',
  'applications.reverse',
] as const satisfies readonly PermissionCatalogEntry['code'][];

const APPROVAL_SET = new Set<string>(APPROVAL_PERMISSION_CODES);

export const isApprovalPermission = (code: string): boolean => APPROVAL_SET.has(code);
