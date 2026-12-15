import { Logger } from '@nestjs/common';
import {
  type Address,
  BirthDateSchema,
  type CpfLookupSource,
  type CpfSituation,
  EmailSchema,
  normalizePhone,
  PATIENT_PHONES_MAX,
  type Phone,
  UfSchema,
} from '@sl/contracts';
import { z } from 'zod';

/**
 * Consulta de CPF no cadastro de paciente (ADR-0012; fornecedor e tela pelo ADR-0046; mãe, telefones e endereço pelo
 * ADR-0047; sexo e e-mail pelo ADR-0048). Fornecedores: `assertiva` (Assertiva Localize v3, finalidade 1, só com o CPF), `simulated` (fora de
 * produção, sem rede) e `disabled`.
 */
export const CPF_LOOKUP_PROVIDER = Symbol('CPF_LOOKUP_PROVIDER');

export type CpfLookupQuery = {
  /** 11 dígitos, já validados. É o único dado que sai do servidor. */
  readonly cpf: string;
};

export type LookupSex = 'female' | 'male';

export type CpfLookupAnswer =
  | {
      readonly matched: true;
      readonly fullName: string;
      readonly socialName: string | null;
      /** `AAAA-MM-DD`, ou `null` quando a fonte não traz uma data válida. */
      readonly birthDate: string | null;
      readonly situation: CpfSituation | null;
      /** (ADR-0048) Só feminino ou masculino; outro valor da fonte vira `null`. */
      readonly sex: LookupSex | null;
      /** (ADR-0047) O nome da mãe, até dois telefones (o telefone e o WhatsApp) e o primeiro endereço da fonte. */
      readonly motherName: string | null;
      readonly phones: readonly Phone[];
      /** (ADR-0048) O primeiro e-mail válido da fonte, normalizado como no cadastro. */
      readonly email: string | null;
      readonly address: Address | null;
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
const MOTHER_NAMES = ['Marta', 'Helena', 'Rosa', 'Lúcia'] as const;

/** (ADR-0046) Data fictícia e fixa para o mesmo CPF: ano de 1950 a 2009, dia de 1 a 28. */
export function simulatedBirthDate(cpf: string): string {
  const year = 1950 + (Number(cpf.slice(2, 5)) % 60);
  const month = 1 + (Number(cpf.slice(5, 7)) % 12);
  const day = 1 + (Number(cpf.slice(7, 9)) % 28);
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * (ADR-0047 e ADR-0048) Contatos fictícios e fixos para o mesmo CPF: a mãe, o telefone `(82) 3333-XXXX`, o WhatsApp
 * `(82) 99999-XXXX`, o e-mail `pessoa.XXXX@exemplo.test` (os 4 últimos dígitos do CPF) e um endereço em Maceió. A API
 * fictícia da web repete a regra.
 */
export function simulatedContacts(
  cpf: string,
): Pick<Extract<CpfLookupAnswer, { matched: true }>, 'motherName' | 'phones' | 'email' | 'address'> {
  const sum = [...cpf].reduce((total, digit) => total + Number(digit), 0);
  const last4 = cpf.slice(7, 11);
  return {
    motherName: `${MOTHER_NAMES[sum % MOTHER_NAMES.length]} ${LAST_NAMES[(sum + 1) % LAST_NAMES.length]}`,
    phones: [
      { number: `+55823333${last4}`, whatsapp: false },
      { number: `+558299999${last4}`, whatsapp: true },
    ],
    email: `pessoa.${last4}@exemplo.test`,
    address: {
      postalCode: '57000000',
      street: 'Rua Fictícia do Teste',
      number: String(1 + (Number(cpf.slice(0, 3)) % 500)),
      complement: null,
      district: 'Bairro Simulado',
      city: 'Maceió',
      uf: 'AL',
    },
  };
}

/**
 * Dados fictícios e determinísticos, só com o CPF e sem custo (ADR-0046 e ADR-0047):
 * - CPF começando com 999 → fornecedor fora do ar;
 * - CPF começando com 000 → CPF não encontrado;
 * - CPF começando com 001 → encontrado sem a mãe, os telefones, o e-mail e o endereço;
 * - qualquer outro → um nome, uma data de nascimento, o sexo do primeiro nome e os contatos fictícios, fixos para o
 *   mesmo CPF.
 */
export class SimulatedCpfLookupProvider implements CpfLookupProvider {
  readonly source = 'simulated' as const;

  lookup({ cpf }: CpfLookupQuery): Promise<CpfLookupAnswer> {
    if (cpf.startsWith('999')) return Promise.reject(new CpfLookupUnavailableError('simulação de queda'));
    if (cpf.startsWith('000')) return Promise.resolve({ matched: false });
    const sum = [...cpf].reduce((total, digit) => total + Number(digit), 0);
    const first = sum % FIRST_NAMES.length;
    const fullName = `${FIRST_NAMES[first]} ${LAST_NAMES[Math.floor(sum / 8) % LAST_NAMES.length]}`;
    return Promise.resolve({
      matched: true,
      fullName,
      socialName: null,
      birthDate: simulatedBirthDate(cpf),
      situation: null,
      // Os primeiros nomes alternam feminino e masculino (Ana, Bruno, Carla…).
      sex: first % 2 === 0 ? 'female' : 'male',
      ...(cpf.startsWith('001')
        ? { motherName: null, phones: [], email: null, address: null }
        : simulatedContacts(cpf)),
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

/**
 * Só o que é usado. `z.object` descarta o resto (os blocos "adicionados", o alerta, o cabeçalho e os demais dados
 * cadastrais). Os blocos de contato fora do formato viram vazios: o nome e a data continuam valendo (ADR-0047 e
 * ADR-0048).
 */
const DadosCadastraisSchema = z.object({
  cpf: z.union([z.string(), z.number()]).nullish(),
  nome: z.unknown().optional(),
  dataNascimento: z.unknown().optional(),
  sexo: z.unknown().optional(),
  maeNome: z.unknown().optional(),
});
const AssertivaCpfSchema = z.object({
  resposta: z
    .object({
      dadosCadastrais: z.union([DadosCadastraisSchema, z.array(DadosCadastraisSchema)]).nullish(),
      telefones: z
        .object({
          moveis: z.array(z.unknown()).nullish().catch(null),
          fixos: z.array(z.unknown()).nullish().catch(null),
        })
        .nullish()
        .catch(null),
      emails: z.array(z.unknown()).nullish().catch(null),
      enderecos: z.array(z.unknown()).nullish().catch(null),
    })
    .nullish(),
});
const AssertivaEmailSchema = z.object({ email: z.string() });
const AssertivaPhoneSchema = z.object({
  numero: z.union([z.string(), z.number()]),
  relacao: z.string().nullish().catch(null),
  aplicativos: z.object({ whatsApp: z.unknown().optional() }).nullish().catch(null),
});
const AssertivaAddressSchema = z.object({
  tipoLogradouro: z.unknown().optional(),
  logradouro: z.unknown().optional(),
  numero: z.unknown().optional(),
  complemento: z.unknown().optional(),
  bairro: z.unknown().optional(),
  cidade: z.unknown().optional(),
  uf: z.unknown().optional(),
  cep: z.unknown().optional(),
});
/** (ADR-0047) Tipos de logradouro abreviados pela Assertiva; outro tipo entra como veio. */
const STREET_TYPES: Readonly<Record<string, string>> = {
  R: 'Rua',
  AV: 'Avenida',
  TV: 'Travessa',
  AL: 'Alameda',
  PC: 'Praça',
  PCA: 'Praça',
  EST: 'Estrada',
  ROD: 'Rodovia',
  LG: 'Largo',
};

/** Texto do fornecedor sem caracteres de controle, com os espaços juntados e cortado no tamanho do cadastro. */
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value)
    // eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto do fornecedor
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return text || null;
}

/** Nome sem caracteres de controle, com os espaços juntados e no tamanho do cadastro. */
function personName(value: unknown): string | null {
  return typeof value === 'string' ? cleanText(value, NAME_MAX) : null;
}

/** (ADR-0047) Telefone da própria pessoa: relação `Direto` ou sem relação. */
const ownPhone = (relacao: string | null | undefined): boolean =>
  !relacao?.trim() || relacao.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase() === 'direto';

/** Em E.164, pela mesma regra do cadastro; aceita também `55…` sem o `+`. */
function phoneNumber(value: string | number): string | null {
  const text = String(value).trim();
  const digits = text.replace(/\D/g, '');
  return normalizePhone(text) ?? (/^55\d{10,11}$/.test(digits) ? normalizePhone(`+${digits}`) : null);
}

/**
 * (ADR-0047) Até dois telefones da própria pessoa: o WhatsApp é o primeiro celular com WhatsApp; o telefone, o primeiro
 * outro número (celulares, depois fixos). Número inválido ou repetido fica de fora.
 */
function phonesFromAssertiva(moveis: readonly unknown[], fixos: readonly unknown[]): Phone[] {
  const own = (list: readonly unknown[], mobile: boolean) =>
    list.flatMap((item) => {
      const parsed = AssertivaPhoneSchema.safeParse(item);
      if (!parsed.success || !ownPhone(parsed.data.relacao)) return [];
      const number = phoneNumber(parsed.data.numero);
      return number ? [{ number, whatsapp: mobile && parsed.data.aplicativos?.whatsApp === true }] : [];
    });
  const mobiles = own(moveis, true);
  const whatsapp = mobiles.find((phone) => phone.whatsapp)?.number ?? null;
  const telephone = [...mobiles, ...own(fixos, false)].find((phone) => phone.number !== whatsapp)?.number ?? null;
  const phones: Phone[] = [
    ...(telephone ? [{ number: telephone, whatsapp: false }] : []),
    ...(whatsapp ? [{ number: whatsapp, whatsapp: true }] : []),
  ];
  return phones.slice(0, PATIENT_PHONES_MAX);
}

/** (ADR-0047) O tipo abreviado vira a palavra inteira, na caixa do logradouro, e não se repete. */
function streetName(type: unknown, name: unknown): string | null {
  const street = cleanText(name, 150);
  if (!street) return null;
  const abbreviation = cleanText(type, 30);
  if (!abbreviation) return street;
  const key = abbreviation.replace(/\./g, '').toUpperCase();
  const word = STREET_TYPES[key] ?? abbreviation;
  const full = street === street.toUpperCase() ? word.toUpperCase() : word;
  const upper = street.toUpperCase();
  if (upper.startsWith(`${word.toUpperCase()} `) || upper.startsWith(`${key} `)) return street;
  return `${full} ${street}`.slice(0, 150).trim();
}

/** (ADR-0047) O primeiro endereço da lista, no formato da ficha; sem logradouro e sem CEP, `null`. */
function addressFromAssertiva(enderecos: readonly unknown[]): Address | null {
  const first = enderecos.find((item) => AssertivaAddressSchema.safeParse(item).success);
  const parsed = AssertivaAddressSchema.safeParse(first);
  if (first === undefined || !parsed.success) return null;
  const raw = parsed.data;
  const cepDigits =
    typeof raw.cep === 'number'
      ? String(raw.cep).padStart(8, '0')
      : typeof raw.cep === 'string'
        ? raw.cep.replace(/\D/g, '')
        : '';
  const uf = UfSchema.safeParse(typeof raw.uf === 'string' ? raw.uf.trim().toUpperCase() : null);
  const address: Address = {
    postalCode: /^\d{8}$/.test(cepDigits) ? cepDigits : null,
    street: streetName(raw.tipoLogradouro, raw.logradouro),
    number: cleanText(raw.numero, 20),
    complement: cleanText(raw.complemento, 80),
    district: cleanText(raw.bairro, 80),
    city: cleanText(raw.cidade, 80),
    uf: uf.success ? uf.data : null,
  };
  return address.street || address.postalCode ? address : null;
}

/** (ADR-0048) `Masculino`/`M` → `male`, `Feminino`/`F` → `female` (sem diferença de caixa e acento); outro → `null`. */
export function sexFromAssertiva(value: unknown): LookupSex | null {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  if (text === 'masculino' || text === 'm') return 'male';
  if (text === 'feminino' || text === 'f') return 'female';
  return null;
}

/** (ADR-0048) O primeiro e-mail válido de `emails[]` (sem data na fonte), pela mesma regra do cadastro. */
function emailFromAssertiva(emails: readonly unknown[]): string | null {
  for (const item of emails) {
    const parsed = AssertivaEmailSchema.safeParse(item);
    const email = parsed.success ? EmailSchema.safeParse(parsed.data.email) : null;
    if (email?.success) return email.data;
  }
  return null;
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
 * A resposta da consulta no formato do cadastro (exportada para os testes, com respostas sintéticas). São lidos o nome,
 * a data de nascimento, o nome da mãe, os telefones e o primeiro endereço (ADR-0047), o sexo e o primeiro e-mail
 * (ADR-0048); sem `dadosCadastrais` ou sem nome,
 * o CPF não foi encontrado. O CPF da resposta, quando vem, tem de ser o pedido.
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
  const motherName = personName(dados.maeNome);
  const telefones = parsed.data.resposta?.telefones;
  return {
    matched: true,
    fullName,
    socialName: null,
    birthDate: isoBirthDate(dados.dataNascimento),
    situation: null,
    sex: sexFromAssertiva(dados.sexo),
    motherName: motherName && motherName.length >= 2 ? motherName : null,
    phones: phonesFromAssertiva(telefones?.moveis ?? [], telefones?.fixos ?? []),
    email: emailFromAssertiva(parsed.data.resposta?.emails ?? []),
    address: addressFromAssertiva(parsed.data.resposta?.enderecos ?? []),
  };
}

/** Libera a conexão sem ler o corpo (que pode trazer dados pessoais). */
async function discard(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

/**
 * A Assertiva Localize v3, só com o CPF e a finalidade 1 (ADR-0046; o que se lê da resposta, ADR-0047):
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
