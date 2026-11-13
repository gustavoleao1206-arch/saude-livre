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
    code: 'appointments.read',
    module: 'appointments',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar agendamentos',
  },
  {
    code: 'applications.read',
    module: 'applications',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar aplicações',
  },
  {
    code: 'sales.read',
    module: 'sales',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar vendas e caixa',
  },
  {
    code: 'packages.read',
    module: 'packages',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar pacotes',
  },
  { code: 'crm.read', module: 'crm', sensitive: false, networkOnly: false, description: 'Consultar CRM comercial' },
  {
    code: 'stock.read',
    module: 'stock',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar estoque de vacinas',
  },
  {
    code: 'purchases.read',
    module: 'purchases',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar compras',
  },
  {
    code: 'suppliers.read',
    module: 'suppliers',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar fornecedores',
  },
  {
    code: 'finance.read',
    module: 'finance',
    sensitive: true,
    networkOnly: false,
    description: 'Consultar o financeiro',
  },
  {
    code: 'reports.read',
    module: 'reports',
    sensitive: false,
    networkOnly: false,
    description: 'Consultar relatórios',
  },
  { code: 'fiscal.read', module: 'fiscal', sensitive: true, networkOnly: false, description: 'Consultar o fiscal' },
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
