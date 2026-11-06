/**
 * Códigos de permissão conhecidos pelo sistema.
 *
 * Regra: a autorização real é SEMPRE verificada no backend. No frontend estes
 * códigos servem apenas para UX (ocultar itens de menu e ações indisponíveis).
 *
 * A lista cresce módulo a módulo (o Módulo 01 introduz o catálogo completo).
 */
export const PERMISSION_CODES = [
  'dashboard.view',
  'patients.read',
  'appointments.read',
  'applications.read',
  'sales.read',
  'packages.read',
  'crm.read',
  'stock.read',
  'purchases.read',
  'suppliers.read',
  'finance.read',
  'reports.read',
  'fiscal.read',
  'admin.units.manage',
  'admin.users.manage',
  'admin.settings.manage',
] as const;
