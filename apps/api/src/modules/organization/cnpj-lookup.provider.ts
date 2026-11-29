import type { CnpjLookupSource } from '@sl/contracts';
import { z } from 'zod';

/**
 * Consulta do cartão CNPJ na Receita (ADR-0022). Provedores: `simulated` (fora de produção, sem chamada externa),
 * `brasilapi` (dados abertos da Receita, gratuita; escolha do proprietário em 28/11/2026) e `disabled`.
 * Só dados da empresa: o quadro de sócios (QSA), o telefone e o e-mail do cartão não são lidos nem guardados (LGPD).
 */
export const CNPJ_LOOKUP_PROVIDER = Symbol('CNPJ_LOOKUP_PROVIDER');

export interface CnpjCard {
  readonly corporateName: string | null;
  readonly tradeName: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  /** 8 dígitos. */
  readonly postalCode: string | null;
  readonly city: string | null;
  /** Duas letras maiúsculas. */
  readonly uf: string | null;
  readonly mainCnae: { readonly code: string; readonly description: string } | null;
  readonly secondaryCnaes: readonly { readonly code: string; readonly description: string }[];
  readonly status: string | null;
  /** `AAAA-MM-DD`. */
  readonly statusDate: string | null;
  readonly openedOn: string | null;
  readonly legalNature: string | null;
  readonly size: string | null;
}

/** Fora do ar, desligada, limite de uso, resposta inesperada ou tempo esgotado: o cadastro não muda. */
export class CnpjLookupUnavailableError extends Error {
  constructor(reason: string) {
    super(`consulta de CNPJ indisponível: ${reason}`);
    this.name = 'CnpjLookupUnavailableError';
  }
}

/** A Receita não tem o CNPJ. */
export class CnpjNotFoundError extends Error {
  constructor() {
    super('CNPJ não encontrado na Receita');
    this.name = 'CnpjNotFoundError';
  }
}

export interface CnpjLookupProvider {
  readonly source: CnpjLookupSource | null;
  /** `cnpj` com 14 caracteres, sem máscara. Lança `CnpjLookupUnavailableError` ou `CnpjNotFoundError`. */
  lookup(cnpj: string): Promise<CnpjCard>;
}

export class DisabledCnpjLookupProvider implements CnpjLookupProvider {
  readonly source = null;
  lookup(): Promise<CnpjCard> {
    return Promise.reject(new CnpjLookupUnavailableError('desligada'));
  }
}

/**
 * Dados fictícios e determinísticos, sem custo nem chamada externa:
 * - CNPJ começando com `99` → fornecedor fora do ar;
 * - CNPJ começando com `00` → não encontrado na Receita;
 * - qualquer outro → um cartão fictício (os textos dizem "Simulada"), ativo.
 */
export class SimulatedCnpjLookupProvider implements CnpjLookupProvider {
  readonly source = 'simulated' as const;

  lookup(cnpj: string): Promise<CnpjCard> {
    if (cnpj.startsWith('99')) return Promise.reject(new CnpjLookupUnavailableError('simulação de queda'));
    if (cnpj.startsWith('00')) return Promise.reject(new CnpjNotFoundError());
    const tail = cnpj.slice(8, 12);
    return Promise.resolve({
      corporateName: `EMPRESA SIMULADA ${tail} LTDA`,
      tradeName: `SIMULADA ${tail}`,
      street: 'RUA SIMULADA',
      number: String(Number(cnpj.slice(9, 12)) || 1),
      complement: null,
      district: 'CENTRO SIMULADO',
      postalCode: '57000000',
      city: 'MACEIO',
      uf: 'AL',
      mainCnae: { code: '8630506', description: 'Serviços de vacinação e imunização humana' },
      secondaryCnaes: [
        { code: '4771701', description: 'Comércio varejista de produtos farmacêuticos, sem manipulação de fórmulas' },
      ],
      status: 'ATIVA',
      statusDate: '2020-01-02',
      openedOn: '2020-01-02',
      legalNature: 'Sociedade Empresária Limitada',
      size: 'MICRO EMPRESA',
    });
  }
}

// ---------------------------------------------------------------- BrasilAPI

const BRASILAPI_URL = 'https://brasilapi.com.br/api/cnpj/v1';
const TIMEOUT_MS = 5_000;

const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => (v === null || v === undefined ? null : String(v).trim() || null));
const isoDate = z
  .string()
  .nullish()
  .transform((v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null));
const cnaeCode = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => {
    const digits = v === null || v === undefined ? '' : String(v).replace(/\D/g, '');
    return digits && Number(digits) !== 0 ? digits.padStart(7, '0').slice(-7) : null;
  });

/**
 * Só os campos usados da resposta da BrasilAPI. O resto (inclusive o `qsa`, o telefone e o e-mail) é ignorado pelo
 * esquema e nunca sai daqui.
 */
const BrasilApiCnpjSchema = z.object({
  razao_social: text,
  nome_fantasia: text,
  descricao_tipo_de_logradouro: text,
  logradouro: text,
  numero: text,
  complemento: text,
  bairro: text,
  cep: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => {
      const digits = v === null || v === undefined ? '' : String(v).replace(/\D/g, '');
      return digits ? digits.padStart(8, '0').slice(-8) : null;
    }),
  municipio: text,
  uf: text.transform((v) => (v && /^[A-Za-z]{2}$/.test(v) ? v.toUpperCase() : null)),
  cnae_fiscal: cnaeCode,
  cnae_fiscal_descricao: text,
  cnaes_secundarios: z
    .array(z.object({ codigo: cnaeCode, descricao: text }))
    .nullish()
    .transform((list) =>
      (list ?? []).flatMap((c) => (c.codigo ? [{ code: c.codigo, description: c.descricao ?? '' }] : [])),
    ),
  descricao_situacao_cadastral: text,
  data_situacao_cadastral: isoDate,
  data_inicio_atividade: isoDate,
  natureza_juridica: text,
  porte: text,
});

/** O logradouro como no cartão: o tipo ("RUA") na frente, se o nome ainda não começa com ele. */
const streetOf = (kind: string | null, name: string | null): string | null => {
  if (!name) return null;
  if (!kind || name.toUpperCase().startsWith(`${kind.toUpperCase()} `)) return name;
  return `${kind} ${name}`;
};

/** A resposta da BrasilAPI no formato do cadastro (exportado para os testes, com uma resposta sintética). */
export function cardFromBrasilApi(payload: unknown): CnpjCard {
  const parsed = BrasilApiCnpjSchema.safeParse(payload);
  if (!parsed.success) throw new CnpjLookupUnavailableError('resposta fora do formato esperado');
  const r = parsed.data;
  return {
    corporateName: r.razao_social,
    tradeName: r.nome_fantasia,
    street: streetOf(r.descricao_tipo_de_logradouro, r.logradouro),
    number: r.numero,
    complement: r.complemento,
    district: r.bairro,
    postalCode: r.cep,
    city: r.municipio,
    uf: r.uf,
    mainCnae: r.cnae_fiscal ? { code: r.cnae_fiscal, description: r.cnae_fiscal_descricao ?? '' } : null,
    secondaryCnaes: r.cnaes_secundarios,
    status: r.descricao_situacao_cadastral,
    statusDate: r.data_situacao_cadastral,
    openedOn: r.data_inicio_atividade,
    legalNature: r.natureza_juridica,
    size: r.porte,
  };
}

/**
 * O nome de cliente enviado à BrasilAPI. O Cloudflare dela recusa (403) o `fetch` do Node sem `user-agent`
 * (conferido em 28/11/2026). O nome é genérico: não identifica a clínica, a rede nem quem consulta.
 */
export const BRASILAPI_USER_AGENT = 'cnpj-lookup/1.0';

/** `GET {BRASILAPI_URL}/{cnpj}`, sem chave. Só o CNPJ sai da API. */
export class BrasilApiCnpjLookupProvider implements CnpjLookupProvider {
  readonly source = 'brasilapi' as const;

  constructor(private readonly fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}

  async lookup(cnpj: string): Promise<CnpjCard> {
    // O CNPJ alfanumérico (formato novo da Receita) ainda não é aceito pela BrasilAPI.
    if (!/^\d{14}$/.test(cnpj)) throw new CnpjLookupUnavailableError('CNPJ alfanumérico');
    let res: Response;
    try {
      res = await this.fetchFn(`${BRASILAPI_URL}/${cnpj}`, {
        headers: { accept: 'application/json', 'user-agent': BRASILAPI_USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new CnpjLookupUnavailableError('falha de rede ou tempo esgotado');
    }
    if (res.status === 404) throw new CnpjNotFoundError();
    if (!res.ok) throw new CnpjLookupUnavailableError(`HTTP ${String(res.status)}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new CnpjLookupUnavailableError('resposta sem JSON');
    }
    return cardFromBrasilApi(body);
  }
}
