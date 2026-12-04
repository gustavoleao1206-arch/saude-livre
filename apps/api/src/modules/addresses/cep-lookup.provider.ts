import { type CepLookupSource, UF_CODES } from '@sl/contracts';
import { z } from 'zod';

/**
 * Consulta do CEP (ADR-0039). Provedores: `simulated` (fora de produção, sem chamada externa), `brasilapi` (a
 * BrasilAPI, gratuita e sem chave, com o ViaCEP como reserva) e `disabled`. Só os 8 dígitos do CEP saem da API.
 */
export const CEP_LOOKUP_PROVIDER = Symbol('CEP_LOOKUP_PROVIDER');

export interface CepAddressData {
  /** 8 dígitos. */
  readonly postalCode: string;
  readonly street: string | null;
  readonly district: string | null;
  readonly city: string | null;
  /** Duas letras maiúsculas. */
  readonly uf: string | null;
  readonly source: CepLookupSource;
}

/** Fora do ar, desligada, resposta inesperada ou tempo esgotado. */
export class CepLookupUnavailableError extends Error {
  constructor(reason: string) {
    super(`consulta de CEP indisponível: ${reason}`);
    this.name = 'CepLookupUnavailableError';
  }
}

/** O CEP não existe. */
export class CepNotFoundError extends Error {
  constructor() {
    super('CEP não encontrado');
    this.name = 'CepNotFoundError';
  }
}

export interface CepLookupProvider {
  /** `false`: a consulta está desligada neste servidor. */
  readonly enabled: boolean;
  /** `cep` com 8 dígitos. Lança `CepLookupUnavailableError` ou `CepNotFoundError`. */
  lookup(cep: string): Promise<CepAddressData>;
}

export class DisabledCepLookupProvider implements CepLookupProvider {
  readonly enabled = false;
  lookup(): Promise<CepAddressData> {
    return Promise.reject(new CepLookupUnavailableError('desligada'));
  }
}

/**
 * Endereços fictícios e determinísticos, sem chamada externa:
 * - CEP começando com `99` → provedor fora do ar;
 * - CEP começando com `00` → não encontrado;
 * - CEP terminando em `000` → CEP geral da cidade (só a cidade e a UF);
 * - qualquer outro → um logradouro fictício ("Simulada"), em Maceió/AL.
 */
export class SimulatedCepLookupProvider implements CepLookupProvider {
  readonly enabled = true;

  lookup(cep: string): Promise<CepAddressData> {
    if (cep.startsWith('99')) return Promise.reject(new CepLookupUnavailableError('simulação de queda'));
    if (cep.startsWith('00')) return Promise.reject(new CepNotFoundError());
    const general = cep.endsWith('000');
    return Promise.resolve({
      postalCode: cep,
      street: general ? null : `Rua Simulada ${cep.slice(5)}`,
      district: general ? null : 'Bairro Simulado',
      city: 'Maceió',
      uf: 'AL',
      source: 'simulated',
    });
  }
}

// ---------------------------------------------------------------- BrasilAPI, com o ViaCEP de reserva

const BRASILAPI_URL = 'https://brasilapi.com.br/api/cep/v1';
const VIACEP_URL = 'https://viacep.com.br/ws';
const TIMEOUT_MS = 5_000;
/** Nome genérico de cliente: não identifica a clínica, a rede nem quem consulta. */
export const CEP_USER_AGENT = 'cep-lookup/1.0';

const UFS = new Set<string>(UF_CODES);
const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const value = String(v)
      // eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto do provedor
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return value || null;
  });
const uf = text.transform((v) => (v && UFS.has(v.toUpperCase()) ? v.toUpperCase() : null));
const cepDigits = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => {
    const digits = v === null || v === undefined ? '' : String(v).replace(/\D/g, '');
    return /^\d{8}$/.test(digits) ? digits : null;
  });

/** Só os campos usados. O tamanho de cada um é limitado ao dos campos do cadastro. */
const clip = (value: string | null, max: number): string | null => (value ? value.slice(0, max).trim() || null : null);

const BrasilApiCepSchema = z.object({ cep: cepDigits, state: uf, city: text, neighborhood: text, street: text });
const ViaCepSchema = z.object({
  cep: cepDigits,
  uf,
  localidade: text,
  bairro: text,
  logradouro: text,
  erro: z.union([z.boolean(), z.string()]).optional(),
});

/** O endereço tem de ser do CEP pedido; a resposta de outro CEP é tratada como resposta inesperada. */
function addressOf(
  cep: string,
  source: CepLookupSource,
  r: { cep: string | null; uf: string | null; city: string | null; district: string | null; street: string | null },
): CepAddressData {
  if (r.cep !== cep) throw new CepLookupUnavailableError('resposta de outro CEP');
  if (!r.city && !r.uf) throw new CepLookupUnavailableError('resposta sem cidade nem UF');
  return {
    postalCode: cep,
    street: clip(r.street, 150),
    district: clip(r.district, 80),
    city: clip(r.city, 80),
    uf: r.uf,
    source,
  };
}

/** A resposta da BrasilAPI no formato do cadastro (exportada para os testes, com respostas sintéticas). */
export function addressFromBrasilApi(cep: string, payload: unknown): CepAddressData {
  const parsed = BrasilApiCepSchema.safeParse(payload);
  if (!parsed.success) throw new CepLookupUnavailableError('resposta fora do formato esperado');
  const r = parsed.data;
  return addressOf(cep, 'brasilapi', {
    cep: r.cep,
    uf: r.state,
    city: r.city,
    district: r.neighborhood,
    street: r.street,
  });
}

/** A resposta do ViaCEP (`{"erro": true}` é o CEP que não existe). */
export function addressFromViaCep(cep: string, payload: unknown): CepAddressData {
  const parsed = ViaCepSchema.safeParse(payload);
  if (!parsed.success) throw new CepLookupUnavailableError('resposta fora do formato esperado');
  const r = parsed.data;
  if (r.erro === true || r.erro === 'true') throw new CepNotFoundError();
  return addressOf(cep, 'viacep', {
    cep: r.cep,
    uf: r.uf,
    city: r.localidade,
    district: r.bairro,
    street: r.logradouro,
  });
}

type Outcome = { readonly kind: 'found'; readonly address: CepAddressData } | { readonly kind: 'not_found' | 'failed' };

/**
 * `GET {BRASILAPI_URL}/{cep}`, sem chave. A BrasilAPI responde 404 também quando os serviços que ela consulta falham
 * (conferido em 04/12/2026: "Todos os serviços de CEP retornaram erro" para um CEP que existe), então, sem endereço,
 * o ViaCEP é consultado. Só o "não existe" explícito do ViaCEP vira CEP não encontrado; o resto é indisponível.
 */
export class BrasilApiCepLookupProvider implements CepLookupProvider {
  readonly enabled = true;

  constructor(private readonly fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}

  async lookup(cep: string): Promise<CepAddressData> {
    const brasil = await this.ask(`${BRASILAPI_URL}/${cep}`, (body) => addressFromBrasilApi(cep, body));
    if (brasil.kind === 'found') return brasil.address;
    const via = await this.ask(`${VIACEP_URL}/${cep}/json/`, (body) => addressFromViaCep(cep, body));
    if (via.kind === 'found') return via.address;
    if (via.kind === 'not_found') throw new CepNotFoundError();
    throw new CepLookupUnavailableError('BrasilAPI e ViaCEP sem endereço');
  }

  private async ask(url: string, read: (body: unknown) => CepAddressData): Promise<Outcome> {
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        headers: { accept: 'application/json', 'user-agent': CEP_USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { kind: 'failed' };
    }
    if (!res.ok) return { kind: res.status === 404 ? 'not_found' : 'failed' };
    try {
      return { kind: 'found', address: read(await res.json()) };
    } catch (error) {
      return { kind: error instanceof CepNotFoundError ? 'not_found' : 'failed' };
    }
  }
}
