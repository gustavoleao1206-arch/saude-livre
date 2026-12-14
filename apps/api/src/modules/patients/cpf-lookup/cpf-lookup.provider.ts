import { Logger } from '@nestjs/common';
import { BirthDateSchema, type CpfLookupSource, type CpfSituation } from '@sl/contracts';
import { z } from 'zod';

/**
 * Consulta de CPF no cadastro de paciente (ADR-0012; fornecedor e tela pelo ADR-0046). Fornecedores: `assertiva`
 * (Assertiva Localize v3, finalidade 1, só com o CPF), `simulated` (fora de produção, sem rede) e `disabled`.
 */
export const CPF_LOOKUP_PROVIDER = Symbol('CPF_LOOKUP_PROVIDER');

export type CpfLookupQuery = {
  /** 11 dígitos, já validados. É o único dado que sai do servidor. */
  readonly cpf: string;
};

export type CpfLookupAnswer =
  | {
      readonly matched: true;
      readonly fullName: string;
      readonly socialName: string | null;
      /** `AAAA-MM-DD`, ou `null` quando a fonte não traz uma data válida. */
      readonly birthDate: string | null;
      readonly situation: CpfSituation | null;
    }
  | { readonly matched: false };

/**
 * Fornecedor fora do ar, desligado, que recusou ou que passou do tempo: o cadastro segue à mão. O motivo é sempre um
 * texto fixo (nunca a URL, o corpo, o token ou a causa original, que podem trazer o CPF).
 */
export class CpfLookupUnavailableError extends Error {
  constructor(
    readonly reason: string,
    readonly status?: number,
  ) {
    super(`consulta de CPF indisponível: ${reason}`);
    this.name = 'CpfLookupUnavailableError';
  }
}

export interface CpfLookupProvider {
  readonly source: CpfLookupSource | null;
  /** Lança `CpfLookupUnavailableError` quando não consegue responder. */
  lookup(query: CpfLookupQuery, signal: AbortSignal): Promise<CpfLookupAnswer>;
}

/** Produção sem contrato: sempre indisponível. */
export class DisabledCpfLookupProvider implements CpfLookupProvider {
  readonly source = null;
  lookup(): Promise<CpfLookupAnswer> {
    return Promise.reject(new CpfLookupUnavailableError('desligada'));
  }
}

const FIRST_NAMES = ['Ana', 'Bruno', 'Carla', 'Daniel', 'Elisa', 'Fábio', 'Gabriela', 'Heitor'] as const;
const LAST_NAMES = ['Teste Simulado', 'Fictício da Silva', 'Exemplo Souza', 'Demonstração Lima'] as const;

/** (ADR-0046) Data fictícia e fixa para o mesmo CPF: ano de 1950 a 2009, dia de 1 a 28. */
export function simulatedBirthDate(cpf: string): string {
  const year = 1950 + (Number(cpf.slice(2, 5)) % 60);
  const month = 1 + (Number(cpf.slice(5, 7)) % 12);
  const day = 1 + (Number(cpf.slice(7, 9)) % 28);
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Dados fictícios e determinísticos, só com o CPF e sem custo (ADR-0046):
 * - CPF começando com 999 → fornecedor fora do ar;
 * - CPF começando com 000 → CPF não encontrado;
 * - qualquer outro → um nome e uma data de nascimento fictícios, fixos para o mesmo CPF.
 */
export class SimulatedCpfLookupProvider implements CpfLookupProvider {
  readonly source = 'simulated' as const;

  lookup({ cpf }: CpfLookupQuery): Promise<CpfLookupAnswer> {
    if (cpf.startsWith('999')) return Promise.reject(new CpfLookupUnavailableError('simulação de queda'));
    if (cpf.startsWith('000')) return Promise.resolve({ matched: false });
    const sum = [...cpf].reduce((total, digit) => total + Number(digit), 0);
    const fullName = `${FIRST_NAMES[sum % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(sum / 8) % LAST_NAMES.length]}`;
    return Promise.resolve({
      matched: true,
      fullName,
      socialName: null,
      birthDate: simulatedBirthDate(cpf),
      situation: null,
    });
  }
}

// ---------------------------------------------------------------- Assertiva Localize v3 (ADR-0046)

export const ASSERTIVA_BASE_URL = 'https://api.assertivasolucoes.com.br';
const TOKEN_PATH = '/oauth2/v3/token';
const CPF_PATH = '/localize/v3/cpf';
/** Finalidade 1 (confirmação de identidade), fixa: outra finalidade pede outro ADR e a decisão do proprietário. */
export const ASSERTIVA_ID_FINALIDADE = '1';
/** Nome genérico de cliente: não identifica a clínica, a rede nem quem consulta. */
export const CPF_LOOKUP_USER_AGENT = 'cpf-lookup/1.0';
/** Sem o `expires_in`, o token vale 60 s (o exemplo da documentação). */
const DEFAULT_TOKEN_TTL_SECONDS = 60;
/** Renova antes do fim: 10 s, ou a metade do prazo se ele for curto. */
const TOKEN_MARGIN_SECONDS = 10;
/** Teto do prazo aceito (o token fica só na memória do processo). */
const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const NAME_MAX = 150;

export interface AssertivaCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

const TokenSchema = z.object({ access_token: z.string().trim().min(1).max(8192), expires_in: z.unknown().optional() });

/** Só o que é usado. `z.object` descarta o resto (telefones, e-mails, endereços, alerta e cabeçalho). */
const DadosCadastraisSchema = z.object({
  cpf: z.union([z.string(), z.number()]).nullish(),
  nome: z.unknown().optional(),
  dataNascimento: z.unknown().optional(),
});
const AssertivaCpfSchema = z.object({
  resposta: z
    .object({ dadosCadastrais: z.union([DadosCadastraisSchema, z.array(DadosCadastraisSchema)]).nullish() })
    .nullish(),
});

/** Nome sem caracteres de controle, com os espaços juntados e no tamanho do cadastro. */
function personName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value
    // eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto do fornecedor
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim();
  return name || null;
}

/** `dd/mm/aaaa` (ou `AAAA-MM-DD`) → `AAAA-MM-DD`; data inválida, futura ou antes de 1900 → `null`. */
export function isoBirthDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})(?:$|[\sT])/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[\sT])/.exec(text);
  const candidate = br ? `${br[3]}-${br[2]}-${br[1]}` : iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  return candidate !== null && BirthDateSchema.safeParse(candidate).success ? candidate : null;
}

/**
 * A resposta da consulta no formato do cadastro (exportada para os testes, com respostas sintéticas). Só o nome e a
 * data de nascimento são lidos; sem `dadosCadastrais` ou sem nome, o CPF não foi encontrado. O CPF da resposta,
 * quando vem, tem de ser o pedido.
 */
export function answerFromAssertiva(cpf: string, payload: unknown): CpfLookupAnswer {
  const parsed = AssertivaCpfSchema.safeParse(payload);
  if (!parsed.success) throw new CpfLookupUnavailableError('resposta fora do formato esperado');
  const raw = parsed.data.resposta?.dadosCadastrais;
  const dados = Array.isArray(raw) ? raw[0] : raw;
  if (!dados) return { matched: false };
  if (dados.cpf !== null && dados.cpf !== undefined) {
    const digits = String(dados.cpf).replace(/\D/g, '').padStart(11, '0');
    if (digits !== cpf) throw new CpfLookupUnavailableError('resposta de outro CPF');
  }
  const fullName = personName(dados.nome);
  if (!fullName) return { matched: false };
  return { matched: true, fullName, socialName: null, birthDate: isoBirthDate(dados.dataNascimento), situation: null };
}

/** Libera a conexão sem ler o corpo (que pode trazer dados pessoais). */
async function discard(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

/**
 * A Assertiva Localize v3, só com o CPF e a finalidade 1 (ADR-0046):
 * - token OAuth2 (`client_credentials`, HTTP Basic) guardado só na memória até perto do `expires_in`; pedidos ao mesmo
 *   tempo esperam o mesmo token; no 401 da consulta, o token é renovado uma vez e a consulta, repetida uma vez;
 * - o `signal` (5 s no serviço) vale para o token e a consulta juntos; sem nova tentativa em 5xx ou tempo esgotado,
 *   porque cada consulta pode ser cobrada;
 * - a URL leva o CPF na query: nenhuma URL, corpo, token ou causa original vai para log, erro ou auditoria. O aviso
 *   no log traz só um motivo fixo e o status HTTP.
 */
export class AssertivaCpfLookupProvider implements CpfLookupProvider {
  readonly source = 'assertiva' as const;
  private readonly logger = new Logger('CpfLookup');
  private token: { readonly value: string; readonly expiresAt: number } | null = null;
  private pendingToken: Promise<string> | null = null;

  constructor(
    private readonly credentials: AssertivaCredentials,
    private readonly fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
    private readonly now: () => number = Date.now,
    private readonly baseUrl: string = ASSERTIVA_BASE_URL,
  ) {}

  async lookup({ cpf }: CpfLookupQuery, signal: AbortSignal): Promise<CpfLookupAnswer> {
    try {
      let token = await this.accessToken(signal);
      let res = await this.query(cpf, token, signal);
      if (res.status === 401) {
        await discard(res);
        this.forget(token);
        token = await this.accessToken(signal);
        res = await this.query(cpf, token, signal);
      }
      if (res.status === 404) {
        await discard(res);
        return { matched: false };
      }
      if (!res.ok) {
        await discard(res);
        throw new CpfLookupUnavailableError('consulta recusada', res.status);
      }
      return answerFromAssertiva(cpf, await this.json(res, signal));
    } catch (error) {
      const unavailable =
        error instanceof CpfLookupUnavailableError
          ? error
          : new CpfLookupUnavailableError(signal.aborted ? 'tempo esgotado' : 'falha de rede');
      this.logger.warn(
        { reason: unavailable.reason, ...(unavailable.status === undefined ? {} : { status: unavailable.status }) },
        'Consulta de CPF na Assertiva indisponível',
      );
      throw unavailable;
    }
  }

  /** O token guardado, enquanto vale; senão, um novo (um só pedido por vez). */
  private accessToken(signal: AbortSignal): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt) return Promise.resolve(this.token.value);
    this.pendingToken ??= this.requestToken(signal).finally(() => {
      this.pendingToken = null;
    });
    return this.pendingToken;
  }

  /** Descarta o token recusado (se ainda for o guardado). */
  private forget(token: string): void {
    if (this.token?.value === token) this.token = null;
  }

  private async requestToken(signal: AbortSignal): Promise<string> {
    const { clientId, clientSecret } = this.credentials;
    const res = await this.fetchFn(new URL(TOKEN_PATH, this.baseUrl), {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        'user-agent': CPF_LOOKUP_USER_AGENT,
      },
      body: 'grant_type=client_credentials',
      signal,
      redirect: 'error',
    });
    if (!res.ok) {
      await discard(res);
      throw new CpfLookupUnavailableError('token recusado', res.status);
    }
    const parsed = TokenSchema.safeParse(await this.json(res, signal));
    if (!parsed.success) throw new CpfLookupUnavailableError('token fora do formato esperado');
    const informed = Number(parsed.data.expires_in);
    const ttl =
      Number.isFinite(informed) && informed > 0 ? Math.min(informed, MAX_TOKEN_TTL_SECONDS) : DEFAULT_TOKEN_TTL_SECONDS;
    const margin = Math.min(TOKEN_MARGIN_SECONDS, ttl / 2);
    this.token = { value: parsed.data.access_token, expiresAt: this.now() + (ttl - margin) * 1000 };
    return parsed.data.access_token;
  }

  private query(cpf: string, token: string, signal: AbortSignal): Promise<Response> {
    const url = new URL(CPF_PATH, this.baseUrl);
    url.searchParams.set('cpf', cpf);
    url.searchParams.set('idFinalidade', ASSERTIVA_ID_FINALIDADE);
    return this.fetchFn(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': CPF_LOOKUP_USER_AGENT },
      signal,
      redirect: 'error',
    });
  }

  /** O JSON da resposta; o erro de leitura (que pode citar trechos do corpo) vira um motivo fixo. */
  private async json(res: Response, signal: AbortSignal): Promise<unknown> {
    try {
      return await res.json();
    } catch {
      throw new CpfLookupUnavailableError(signal.aborted ? 'tempo esgotado' : 'resposta que não é JSON');
    }
  }
}
