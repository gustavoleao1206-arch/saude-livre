import {
  type BrTimezone,
  cleanText,
  CreateLegalEntityRequestSchema,
  CreateUnitRequestSchema,
  CreateUserRequestSchema,
  type Uf,
} from '@sl/contracts';
import type { z } from 'zod';

/** Nome padrão do administrador inicial (decisão do proprietário, 06/11/2026). */
export const DEFAULT_ADMIN_NAME = 'Luis Thiago Leão Amorim';

export interface LegalEntityPlan {
  cnpj: string;
  corporateName: string;
  tradeName: string | null;
}

export interface UnitPlan {
  /** Índice em `BootstrapPlan.legalEntities`. */
  legalEntityIndex: number;
  name: string;
  code: string;
  city: string;
  uf: Uf;
  timezone: BrTimezone;
  cnes: string | null;
}

export interface BootstrapPlan {
  mode: 'standard' | 'demo';
  tenant: { name: string; slug: string };
  legalEntities: LegalEntityPlan[];
  units: UnitPlan[];
  admin: { name: string; email: string };
}

/** Entrada crua (flags, variáveis de ambiente ou respostas do terminal). */
export interface BootstrapRawInput {
  tenantName?: string;
  cnpj?: string;
  corporateName?: string;
  tradeName?: string;
  unitName?: string;
  unitCode?: string;
  unitCity?: string;
  unitUf?: string;
  unitTimezone?: string;
  unitCnes?: string;
  adminName?: string;
  adminEmail?: string;
}

export type BootstrapField = keyof BootstrapRawInput;

export interface BootstrapIssue {
  field: BootstrapField;
  message: string;
}

export class BootstrapInputError extends Error {
  override readonly name = 'BootstrapInputError';
  constructor(readonly issues: BootstrapIssue[]) {
    super(issues.map((i) => `${i.field}: ${i.message}`).join('; '));
  }
}

const le = CreateLegalEntityRequestSchema.shape;
const unit = CreateUnitRequestSchema.shape;
const user = CreateUserRequestSchema.shape;

/**
 * Regras de cada campo: os MESMOS esquemas dos contratos usados pela API
 * (`CreateLegalEntityRequest`, `CreateUnitRequest`, `CreateUserRequest`).
 */
export const BOOTSTRAP_FIELD_SCHEMAS = {
  tenantName: cleanText(2, 200),
  cnpj: le.cnpj,
  corporateName: le.corporateName,
  tradeName: le.tradeName,
  unitName: unit.name,
  unitCode: unit.code,
  unitCity: unit.city,
  unitUf: unit.uf,
  unitTimezone: unit.timezone,
  unitCnes: unit.cnes,
  adminName: user.name,
  adminEmail: user.email,
} satisfies Record<BootstrapField, z.ZodType>;

/** Campos opcionais (em branco = nulo). */
export const OPTIONAL_FIELDS: ReadonlySet<BootstrapField> = new Set(['tradeName', 'unitCnes']);

/** Fuso padrão por UF (o mais comum no estado); o usuário pode informar outro. */
export const DEFAULT_TIMEZONE_BY_UF: Record<Uf, BrTimezone> = {
  AC: 'America/Rio_Branco',
  AL: 'America/Maceio',
  AP: 'America/Belem',
  AM: 'America/Manaus',
  BA: 'America/Bahia',
  CE: 'America/Fortaleza',
  DF: 'America/Sao_Paulo',
  ES: 'America/Sao_Paulo',
  GO: 'America/Sao_Paulo',
  MA: 'America/Fortaleza',
  MT: 'America/Cuiaba',
  MS: 'America/Campo_Grande',
  MG: 'America/Sao_Paulo',
  PA: 'America/Belem',
  PB: 'America/Fortaleza',
  PR: 'America/Sao_Paulo',
  PE: 'America/Recife',
  PI: 'America/Fortaleza',
  RJ: 'America/Sao_Paulo',
  RN: 'America/Fortaleza',
  RS: 'America/Sao_Paulo',
  RO: 'America/Porto_Velho',
  RR: 'America/Boa_Vista',
  SC: 'America/Sao_Paulo',
  SP: 'America/Sao_Paulo',
  SE: 'America/Maceio',
  TO: 'America/Araguaina',
};

/** Normaliza antes de validar: UF em maiúsculas; ausente vira `undefined`. */
function prepare(field: BootstrapField, value: string | undefined): unknown {
  if (value === undefined) return OPTIONAL_FIELDS.has(field) ? null : undefined;
  if (field === 'unitUf') return value.trim().toUpperCase();
  return value;
}

/** Valida um campo isolado (usado também pelo modo interativo, a cada resposta). */
export function validateBootstrapField(
  field: BootstrapField,
  value: string | undefined,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const parsed = BOOTSTRAP_FIELD_SCHEMAS[field].safeParse(prepare(field, value));
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'Valor inválido' };
}

/** Slug do tenant: minúsculas sem acento, dígitos e hífen (máx. 60). */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'rede';
}

/** Valida a entrada do bootstrap padrão (1 CNPJ, 1 unidade, administrador). */
export function buildBootstrapPlan(raw: BootstrapRawInput): BootstrapPlan {
  const input: BootstrapRawInput = { ...raw, adminName: raw.adminName ?? DEFAULT_ADMIN_NAME };
  if (input.unitTimezone === undefined && input.unitUf !== undefined) {
    const uf = input.unitUf.trim().toUpperCase() as Uf;
    if (uf in DEFAULT_TIMEZONE_BY_UF) input.unitTimezone = DEFAULT_TIMEZONE_BY_UF[uf];
  }

  const issues: BootstrapIssue[] = [];
  const values: Partial<Record<BootstrapField, unknown>> = {};
  for (const field of Object.keys(BOOTSTRAP_FIELD_SCHEMAS) as BootstrapField[]) {
    const result = validateBootstrapField(field, input[field]);
    if (result.ok) values[field] = result.value;
    else issues.push({ field, message: input[field] === undefined ? 'Campo obrigatório' : result.message });
  }
  if (issues.length > 0) throw new BootstrapInputError(issues);

  const tenantName = values.tenantName as string;
  return {
    mode: 'standard',
    tenant: { name: tenantName, slug: slugify(tenantName) },
    legalEntities: [
      {
        cnpj: values.cnpj as string,
        corporateName: values.corporateName as string,
        tradeName: values.tradeName as string | null,
      },
    ],
    units: [
      {
        legalEntityIndex: 0,
        name: values.unitName as string,
        code: values.unitCode as string,
        city: values.unitCity as string,
        uf: values.unitUf as Uf,
        timezone: values.unitTimezone as BrTimezone,
        cnes: values.unitCnes as string | null,
      },
    ],
    admin: { name: values.adminName as string, email: values.adminEmail as string },
  };
}

/** E-mail fictício padrão do modo --demo (domínio reservado `.test`, RFC 2606). */
export const DEMO_ADMIN_EMAIL = 'admin@rede-demo.test';

/**
 * Rede de DEMONSTRAÇÃO com dados fictícios: 2 CNPJs (um numérico e um alfanumérico, ambos
 * com dígitos verificadores válidos) e 4 unidades no Nordeste. Passa pelos mesmos esquemas.
 */
export function buildDemoPlan(admin: { name?: string; email?: string } = {}): BootstrapPlan {
  const legalEntities = [
    CreateLegalEntityRequestSchema.parse({
      cnpj: '11.222.333/0001-81',
      corporateName: 'Rede Demo Vacinas Nordeste Ltda',
      tradeName: 'Rede Demo Vacinas',
    }),
    CreateLegalEntityRequestSchema.parse({
      cnpj: '12.ABC.345/01DE-35',
      corporateName: 'Demo Imunizações Bahia e Ceará Ltda',
      tradeName: 'Demo Imunizações',
    }),
  ];
  const unitSchema = CreateUnitRequestSchema.omit({ legalEntityId: true });
  const units: UnitPlan[] = [
    { le: 0, name: 'Demo Maceió - Ponta Verde', code: 'MCZ-01', city: 'Maceió', uf: 'AL' },
    { le: 0, name: 'Demo Recife - Boa Viagem', code: 'REC-01', city: 'Recife', uf: 'PE' },
    { le: 1, name: 'Demo Salvador - Pituba', code: 'SSA-01', city: 'Salvador', uf: 'BA' },
    { le: 1, name: 'Demo Fortaleza - Aldeota', code: 'FOR-01', city: 'Fortaleza', uf: 'CE' },
  ].map(({ le: legalEntityIndex, ...u }) => {
    const parsed = unitSchema.parse({ ...u, timezone: DEFAULT_TIMEZONE_BY_UF[u.uf as Uf], cnes: null });
    return { legalEntityIndex, ...parsed };
  });

  return {
    mode: 'demo',
    tenant: { name: 'Rede Demo Vacinas Nordeste', slug: 'rede-demo' },
    legalEntities: legalEntities.map((l) => ({ cnpj: l.cnpj, corporateName: l.corporateName, tradeName: l.tradeName })),
    units,
    admin: {
      name: user.name.parse(admin.name ?? DEFAULT_ADMIN_NAME),
      email: user.email.parse(admin.email ?? DEMO_ADMIN_EMAIL),
    },
  };
}
