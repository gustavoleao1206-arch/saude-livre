import type { Uf } from '@sl/contracts';
import { z } from 'zod';

/**
 * API oficial do IBPT, "De Olho no Imposto" (ADR-0049 etapa 2): `GET /api/v1/servicos`, gratuita, com o token e o CNPJ de
 * quem consulta. Vão só o token, o CNPJ, o código NBS e o estado; a descrição, a unidade e o valor, que a API exige, são
 * fixos e genéricos. Nunca vai dado de venda, de paciente ou de vacina.
 *
 * O token é parâmetro da URL (a API não tem outra forma): por isso a URL, o corpo e o erro do `fetch` nunca vão para log
 * nem para a mensagem do erro, e a consulta não segue redirecionamento.
 */
export const IBPT_PROVIDER = Symbol('IBPT_PROVIDER');

const IBPT_SERVICES_URL = 'https://apidoni.ibpt.org.br/api/v1/servicos';
const TIMEOUT_MS = 10_000;
/** A resposta é uma linha da tabela: acima disso, não é ela. */
const MAX_RESPONSE_CHARS = 256 * 1024;
/** Nome genérico de cliente: não identifica a clínica nem a rede. */
export const IBPT_USER_AGENT = 'tax-table-client/1.0';

/** Os percentuais de um serviço, já conferidos. */
export interface IbptQuote {
  /** NBS, 9 dígitos. */
  readonly serviceCode: string;
  readonly uf: Uf;
  /** Percentuais com 2 casas. */
  readonly federal: string;
  readonly state: string;
  readonly municipal: string;
  /** AAAA-MM-DD. */
  readonly validFrom: string;
  readonly validTo: string;
  readonly tableVersion: string;
  readonly tableKey: string | null;
}

export interface IbptRequest {
  readonly token: string;
  readonly cnpj: string;
  readonly serviceCode: string;
  readonly uf: Uf;
}

export type IbptFailure = 'token_rejected' | 'code_not_found' | 'invalid_response' | 'unavailable';

/** Motivo fixo, sem a URL, o corpo nem a causa (podem trazer o token). */
export class IbptError extends Error {
  override readonly name = 'IbptError';
  constructor(readonly reason: IbptFailure) {
    super(`consulta ao IBPT: ${reason}`);
  }
}

export interface IbptProvider {
  /** `false`: a consulta está desligada neste servidor. */
  readonly enabled: boolean;
  /** Lança só `IbptError`. */
  quote(request: IbptRequest): Promise<IbptQuote>;
}

export class DisabledIbptProvider implements IbptProvider {
  readonly enabled = false;
  quote(): Promise<IbptQuote> {
    return Promise.reject(new IbptError('unavailable'));
  }
}

// ---------------------------------------------------------------- leitura (a API e o CSV usam as mesmas regras)

/** "31/12/2026" ou "2026-12-31" (com ou sem hora) → "2026-12-31". Nulo: não é uma data. */
export function ibptDate(value: string): string | null {
  const text = value.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T].*)?$/.exec(text);
  const iso = br ? `${br[3]}-${br[2]}-${br[1]}` : /^(\d{4}-\d{2}-\d{2})(?:[ T].*)?$/.exec(text)?.[1];
  return iso && z.iso.date().safeParse(iso).success ? iso : null;
}

const percent = (value: number): string | null =>
  Number.isFinite(value) && value >= 0 && value <= 100 ? value.toFixed(2) : null;

const label = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim();
  // Vai para a nota: só letras, números e a pontuação de uma versão.
  return /^[\w.\-/]{1,30}$/.test(text) ? text : null;
};

export interface IbptRow {
  readonly federal: number;
  readonly state: number;
  readonly municipal: number;
  readonly validFrom: string;
  readonly validTo: string;
  readonly version: string | null | undefined;
  readonly key: string | null | undefined;
}

/**
 * Confere uma linha da tabela. Nula se algo não fecha: percentual fora de 0 a 100, federal zerado (todo serviço tem
 * tributo federal: zero é falta de dado), vigência ausente ou invertida, ou sem versão. Nunca completa o que falta.
 */
export function quoteFromRow(serviceCode: string, uf: Uf, row: IbptRow): IbptQuote | null {
  const federal = percent(row.federal);
  const state = percent(row.state);
  const municipal = percent(row.municipal);
  const validFrom = ibptDate(row.validFrom);
  const validTo = ibptDate(row.validTo);
  const tableVersion = label(row.version);
  if (federal === null || state === null || municipal === null || Number(federal) === 0) return null;
  if (!validFrom || !validTo || validTo < validFrom || !tableVersion) return null;
  return { serviceCode, uf, federal, state, municipal, validFrom, validTo, tableVersion, tableKey: label(row.key) };
}

/** `ServicoDTO` do Swagger oficial (só os campos usados). `Importado` não se aplica: o serviço é nacional. */
const ServiceSchema = z.object({
  Codigo: z.string(),
  UF: z.string(),
  Nacional: z.number(),
  Estadual: z.number(),
  Municipal: z.number(),
  VigenciaInicio: z.string(),
  VigenciaFim: z.string(),
  Versao: z.string(),
  Chave: z.string().nullish(),
});

/** Sem o código na tabela, a API devolve 200 com o serviço vazio: código, estado, vigência e versão nulos e tudo zerado. */
const EmptyServiceSchema = z.object({
  Codigo: z.literal('').nullable(),
  UF: z.literal('').nullable(),
  Nacional: z.literal(0),
  Versao: z.literal('').nullable(),
});

/**
 * A resposta da API como percentuais conferidos: a linha do código e do estado pedidos. O Swagger oficial promete uma
 * lista, mas quem usa a API recebe UM objeto, e a nossa primeira consulta real (21/12/2026) foi recusada por isso. Lê os
 * dois.
 */
export function quoteFromApi(request: Pick<IbptRequest, 'serviceCode' | 'uf'>, payload: unknown): IbptQuote {
  const items: unknown[] = Array.isArray(payload) ? payload : [payload];
  if (items.every((item) => EmptyServiceSchema.safeParse(item).success)) throw new IbptError('code_not_found');
  for (const item of items) {
    const parsed = ServiceSchema.safeParse(item);
    if (!parsed.success) continue;
    const s = parsed.data;
    if (s.Codigo.replace(/\D/g, '') !== request.serviceCode || s.UF.trim().toUpperCase() !== request.uf) continue;
    const quote = quoteFromRow(request.serviceCode, request.uf, {
      federal: s.Nacional,
      state: s.Estadual,
      municipal: s.Municipal,
      validFrom: s.VigenciaInicio,
      validTo: s.VigenciaFim,
      version: s.Versao,
      key: s.Chave,
    });
    if (quote) return quote;
  }
  throw new IbptError('invalid_response');
}

export class HttpIbptProvider implements IbptProvider {
  readonly enabled = true;

  constructor(private readonly fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}

  async quote(request: IbptRequest): Promise<IbptQuote> {
    const query = new URLSearchParams({
      token: request.token,
      cnpj: request.cnpj,
      codigo: request.serviceCode,
      uf: request.uf,
      descricao: 'SERVICO',
      unidadeMedida: 'UN',
      valor: '1',
    });
    let status: number;
    let body: string;
    try {
      const res = await this.fetchFn(`${IBPT_SERVICES_URL}?${query.toString()}`, {
        headers: { accept: 'application/json', 'user-agent': IBPT_USER_AGENT },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      body = await res.text();
    } catch {
      throw new IbptError('unavailable');
    }
    if (status === 401 || status === 403) throw new IbptError('token_rejected');
    if (status === 404) throw new IbptError('code_not_found');
    if (status === 429 || status >= 500) throw new IbptError('unavailable');
    if (status !== 200 || body.length > MAX_RESPONSE_CHARS) throw new IbptError('invalid_response');
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new IbptError('invalid_response');
    }
    return quoteFromApi(request, payload);
  }
}
