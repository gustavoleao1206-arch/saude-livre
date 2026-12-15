import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { loadEnv } from '../../../core/config/env.js';
import { cpfLookupProviderFor } from '../patients.module.js';
import {
  answerFromAssertiva,
  ASSERTIVA_BASE_URL,
  AssertivaCpfLookupProvider,
  CPF_LOOKUP_USER_AGENT,
  CpfLookupUnavailableError,
  DisabledCpfLookupProvider,
  isoBirthDate,
  SimulatedCpfLookupProvider,
  simulatedBirthDate,
  simulatedContacts,
} from './cpf-lookup.provider.js';

/** CPF sintético com dígitos verificadores válidos (não é de ninguém). */
const CPF = '52998224725';
/** Chaves e token fictícios: nunca os reais. */
const CREDENTIALS = { clientId: 'cliente-ficticio-123', clientSecret: 'segredo-ficticio-456' };
const TOKEN = 'token-ficticio-abc';
const BASIC = `Basic ${Buffer.from('cliente-ficticio-123:segredo-ficticio-456').toString('base64')}`;
const NAME = 'Pessoa Fictícia da Silva';
const MOTHER = 'MAE FICTICIA DA SILVA';

/**
 * Resposta sintética no formato documentado da Localize v3 (referência lida em 15/12/2026), com os blocos que devem ser
 * descartados.
 */
const LOCALIZE = {
  cabecalho: { protocolo: 'PROTOCOLO-FICTICIO-1', produto: 'Localize', funcionalidade: 'CPF', finalidade: 1 },
  resposta: {
    dadosCadastrais: {
      cpf: '529.982.247-25',
      nome: NAME,
      dataNascimento: '21/07/1985',
      sexo: 'Feminino',
      idade: 41,
      rg: '000000000',
      situacaoCadastral: 'REGULAR',
      maeNome: MOTHER,
      maeCpf: '111.444.777-35',
      maeDataNascimento: '10/09/1963',
    },
    telefones: {
      fixos: [
        { numero: '(82) 3333-0000', relacao: 'Direto', naoPerturbe: false, aplicativos: { whatsAppBusiness: true } },
      ],
      moveis: [
        { numero: '(82) 98888-0000', relacao: 'Parente', aplicativos: { whatsApp: true } },
        {
          numero: '(82) 99999-0000',
          relacao: 'Direto',
          naoPerturbe: true,
          hotphone: true,
          aplicativos: { whatsApp: true },
        },
      ],
    },
    telefonesAdicionados: { moveis: [{ id: 2, numero: '(82) 97777-0000', aplicativos: { whatsApp: true } }] },
    enderecos: [
      {
        tipoLogradouro: 'R',
        logradouro: 'FICTICIA DO TESTE',
        numero: 100,
        complemento: '1 ANDAR',
        bairro: 'CENTRO',
        cidade: 'MACEIO',
        uf: 'AL',
        cep: '57000-000',
        latitude: '-9.6',
        longitude: '-35.7',
        precisaoCep: 'CONFIRMADA',
      },
      { tipoLogradouro: 'AV', logradouro: 'ANTIGA', numero: '1', cidade: 'RECIFE', uf: 'PE', cep: '50000-000' },
    ],
    enderecosAdicionados: [{ id: 1, logradouro: 'Rua Adicionada', cep: '57000-001' }],
    emails: [{ email: ' Pessoa.Ficticia@Exemplo.TEST ' }, { email: 'antigo@exemplo.test' }],
    emailsAdicionados: [{ id: 1, email: 'adicionado@exemplo.test' }],
    participacoesEmpresas: [{ cnpj: '11.222.333/0001-81', razaoSocial: 'EMPRESA FICTICIA' }],
    possivelHistoricoProfissional: [{ rendaEstimada: 'R$ 999,99' }],
  },
  alerta: '',
};
/** O que a API devolve para a resposta acima (ADR-0047 e ADR-0048). */
const FOUND = {
  matched: true,
  fullName: NAME,
  socialName: null,
  birthDate: '1985-07-21',
  situation: null,
  sex: 'female',
  motherName: MOTHER,
  phones: [
    { number: '+558233330000', whatsapp: false },
    { number: '+5582999990000', whatsapp: true },
  ],
  email: 'pessoa.ficticia@exemplo.test',
  address: {
    postalCode: '57000000',
    street: 'RUA FICTICIA DO TESTE',
    number: '100',
    complement: '1 ANDAR',
    district: 'CENTRO',
    city: 'MACEIO',
    uf: 'AL',
  },
} as const;
/** Só os dados cadastrais, para os testes das regras dos contatos. */
const withContacts = (resposta: Record<string, unknown>) =>
  answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { cpf: CPF, nome: NAME }, ...resposta } });
const SENSITIVE = [
  CPF,
  '529.982.247-25',
  NAME,
  '21/07/1985',
  '1985-07-21',
  TOKEN,
  CREDENTIALS.clientId,
  CREDENTIALS.clientSecret,
  BASIC,
  '99999-0000',
  '999990000',
  '3333-0000',
  'pessoa.ficticia@exemplo.test',
  'FICTICIA DO TESTE',
  '57000',
  MOTHER,
  'PROTOCOLO-FICTICIO-1',
];

const signal = () => AbortSignal.timeout(5_000);

describe('consulta de CPF simulada e desligada (ADR-0046, ADR-0047, ADR-0048)', () => {
  it('simulada: só com o CPF, nome, data, sexo e contatos fictícios e fixos; 000 não encontrado; 999 fora do ar', async () => {
    const simulated = new SimulatedCpfLookupProvider();
    const found = await simulated.lookup({ cpf: CPF });
    expect(found).toEqual({
      matched: true,
      // Os mesmos dados da API fictícia da web (apps/web, tests/patients/cpf-lookup-data.test.ts).
      fullName: 'Heitor Exemplo Souza',
      socialName: null,
      birthDate: '1988-11-20',
      situation: null,
      sex: 'male',
      motherName: 'Lúcia Teste Simulado',
      phones: [
        { number: '+558233334725', whatsapp: false },
        { number: '+5582999994725', whatsapp: true },
      ],
      email: 'pessoa.4725@exemplo.test',
      address: {
        postalCode: '57000000',
        street: 'Rua Fictícia do Teste',
        number: '30',
        complement: null,
        district: 'Bairro Simulado',
        city: 'Maceió',
        uf: 'AL',
      },
    });
    expect(await simulated.lookup({ cpf: CPF })).toEqual(found);
    expect(simulatedContacts(CPF)).toEqual({
      motherName: found.matched && found.motherName,
      phones: found.matched && found.phones,
      email: found.matched && found.email,
      address: found.matched && found.address,
    });
    // O sexo acompanha o primeiro nome: 111.444.777-35 é "Elisa Fictício da Silva".
    expect(await simulated.lookup({ cpf: '11144477735' })).toMatchObject({
      fullName: 'Elisa Fictício da Silva',
      sex: 'female',
    });
    // 001: encontrado sem a mãe, os telefones, o e-mail e o endereço (o sexo continua).
    expect(await simulated.lookup({ cpf: '00123456797' })).toMatchObject({
      matched: true,
      sex: expect.stringMatching(/^(female|male)$/) as unknown,
      motherName: null,
      phones: [],
      email: null,
      address: null,
    });
    expect(await simulated.lookup({ cpf: '00012345690' })).toEqual({ matched: false });
    await expect(simulated.lookup({ cpf: '99912345600' })).rejects.toBeInstanceOf(CpfLookupUnavailableError);
    await expect(new DisabledCpfLookupProvider().lookup()).rejects.toBeInstanceOf(CpfLookupUnavailableError);
  });

  it('a data simulada é sempre válida: ano de 1950 a 2009, dia de 1 a 28', () => {
    for (const cpf of ['00000000000', '99999999999', '12345678909', '52998224725']) {
      const date = simulatedBirthDate(cpf);
      expect(isoBirthDate(date), cpf).toBe(date);
      expect(Number(date.slice(0, 4))).toBeGreaterThanOrEqual(1950);
      expect(Number(date.slice(0, 4))).toBeLessThanOrEqual(2009);
      expect(Number(date.slice(8))).toBeLessThanOrEqual(28);
    }
  });

  it('a configuração escolhe o fornecedor; a Assertiva só com as duas chaves e em produção', () => {
    const keys = (extra: Record<string, string>) =>
      loadEnv({
        DATABASE_URL: 'postgresql://sl_app:x@127.0.0.1:5433/sl_test',
        SESSION_PEPPER: Buffer.alloc(32, 1).toString('base64'),
        DATA_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
        BLIND_INDEX_KEY: Buffer.alloc(32, 3).toString('base64'),
        ...extra,
      });
    const production = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
    expect(cpfLookupProviderFor(keys({}))).toBeInstanceOf(SimulatedCpfLookupProvider);
    expect(cpfLookupProviderFor(keys(production))).toBeInstanceOf(DisabledCpfLookupProvider);
    const assertiva = cpfLookupProviderFor(
      keys({
        ...production,
        CPF_LOOKUP_PROVIDER: 'assertiva',
        ASSERTIVA_CLIENT_ID: CREDENTIALS.clientId,
        ASSERTIVA_CLIENT_SECRET: CREDENTIALS.clientSecret,
      }),
    );
    expect(assertiva).toBeInstanceOf(AssertivaCpfLookupProvider);
    expect(assertiva.source).toBe('assertiva');
  });
});

describe('Assertiva: leitura da resposta (ADR-0046, ADR-0047, ADR-0048)', () => {
  it('o nome, a data (dd/mm/aaaa → ISO), o sexo, a mãe, até dois telefones, o 1º e-mail e o 1º endereço; o resto é descartado', () => {
    const answer = answerFromAssertiva(CPF, LOCALIZE);
    expect(answer).toEqual(FOUND);
    const text = JSON.stringify(answer);
    for (const dropped of [
      'antigo@', // segundo e-mail
      'adicionado@', // e-mail "adicionado"
      '98888', // celular de parente
      '97777', // telefone "adicionado"
      'Adicionada',
      'ANTIGA', // segundo endereço
      'RECIFE',
      '-9.6',
      'CONFIRMADA',
      'PROTOCOLO',
      'Feminino',
      'REGULAR',
      '111.444.777-35',
      '1963',
      'EMPRESA',
      'R$',
    ]) {
      expect(text, dropped).not.toContain(dropped);
    }
    expect(Object.keys(answer).sort()).toEqual([
      'address',
      'birthDate',
      'email',
      'fullName',
      'matched',
      'motherName',
      'phones',
      'sex',
      'situation',
      'socialName',
    ]);
  });

  it('telefones: só os da própria pessoa; o WhatsApp é o 1º celular com WhatsApp; o telefone, o 1º outro número', () => {
    const phones = (telefones: unknown) => {
      const answer = withContacts({ telefones });
      return answer.matched ? answer.phones : null;
    };
    // Sem celular com WhatsApp: o telefone é o primeiro celular, e não há WhatsApp.
    expect(phones({ moveis: [{ numero: '(82) 99999-0001' }, { numero: '(82) 99999-0002' }] })).toEqual([
      { number: '+5582999990001', whatsapp: false },
    ]);
    // Só fixos: o primeiro fixo; o whatsAppBusiness do fixo não conta.
    expect(phones({ fixos: [{ numero: '8233330001', aplicativos: { whatsAppBusiness: true } }] })).toEqual([
      { number: '+558233330001', whatsapp: false },
    ]);
    // O mesmo número com e sem WhatsApp não se repete; o telefone passa ao próximo número.
    expect(
      phones({
        moveis: [
          { numero: '(82) 99999-0001', aplicativos: { whatsApp: true } },
          { numero: '82 99999 0001' },
          { numero: '(82) 99999-0002' },
        ],
        fixos: [{ numero: '(82) 3333-0001' }],
      }),
    ).toEqual([
      { number: '+5582999990002', whatsapp: false },
      { number: '+5582999990001', whatsapp: true },
    ]);
    // Relação de outra pessoa fica de fora; "direto" sem acento ou caixa diferente vale; sem relação vale.
    expect(
      phones({
        moveis: [
          { numero: '(82) 99999-0003', relacao: 'Parente', aplicativos: { whatsApp: true } },
          { numero: '(82) 99999-0004', relacao: ' DIRETO ', aplicativos: { whatsApp: true } },
        ],
        fixos: [{ numero: '(82) 3333-0002', relacao: 'Comercial' }, { numero: '(82) 3333-0003' }],
      }),
    ).toEqual([
      { number: '+558233330003', whatsapp: false },
      { number: '+5582999990004', whatsapp: true },
    ]);
    // Número inválido, sem número, como número ou com 55 na frente.
    expect(
      phones({
        moveis: [{ numero: '(00) 99999-0000' }, { relacao: 'Direto' }, { numero: 'texto' }, 5582999990005],
        fixos: [{ numero: 558233330005 }],
      }),
    ).toEqual([{ number: '+558233330005', whatsapp: false }]);
    // Blocos fora do formato viram vazios, e o nome continua.
    for (const bad of [[], 'texto', null, { moveis: 'x', fixos: [1] }]) expect(phones(bad)).toEqual([]);
  });

  it('endereço: o primeiro da lista, com o tipo por extenso; CEP e UF conferidos; sem rua e sem CEP, nenhum', () => {
    const address = (enderecos: unknown) => {
      const answer = withContacts({ enderecos });
      return answer.matched ? answer.address : undefined;
    };
    expect(
      address([
        { tipoLogradouro: 'Av.', logradouro: 'Fictícia', numero: '10A', bairro: 'Centro', uf: 'al', cep: 57000000 },
      ]),
    ).toEqual({
      postalCode: '57000000',
      street: 'Avenida Fictícia',
      number: '10A',
      complement: null,
      district: 'Centro',
      city: null,
      uf: 'AL',
    });
    // O tipo não se repete; tipo desconhecido entra como veio; CEP como número sem o zero da frente.
    expect(address([{ tipoLogradouro: 'R', logradouro: 'RUA FICTICIA', cep: 1310100 }])).toMatchObject({
      street: 'RUA FICTICIA',
      postalCode: '01310100',
    });
    expect(address([{ tipoLogradouro: 'QD', logradouro: 'FICTICIA 1', cep: '57000-000' }])).toMatchObject({
      street: 'QD FICTICIA 1',
    });
    // CEP incompleto e UF inexistente viram null; os textos são limpos e cortados.
    expect(
      address([{ logradouro: `RUA\u0000 ${'A'.repeat(200)}`, cep: '570', uf: 'XX', complemento: 'B'.repeat(90) }]),
    ).toMatchObject({ postalCode: null, uf: null, complement: 'B'.repeat(80) });
    expect(address([{ logradouro: `RUA ${'A'.repeat(200)}` }])?.street).toHaveLength(150);
    // Sem rua e sem CEP: nenhum endereço. Item que não é objeto é pulado. Bloco fora do formato: nenhum.
    expect(address([{ bairro: 'Centro', cidade: 'Maceió' }])).toBeNull();
    expect(address(['texto', { logradouro: 'Fictícia', cep: '57000-000' }])).toMatchObject({ street: 'Fictícia' });
    for (const bad of [[], 'texto', null, {}]) expect(address(bad)).toBeNull();
  });

  it('(ADR-0048) o sexo: Masculino/M e Feminino/F, sem diferença de caixa e acento; outro valor, null', () => {
    const sex = (sexo: unknown) => {
      const answer = answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { nome: NAME, sexo } } });
      return answer.matched ? answer.sex : undefined;
    };
    for (const male of ['Masculino', 'MASCULINO', ' masculino ', 'M', 'm']) expect(sex(male), male).toBe('male');
    for (const female of ['Feminino', 'FEMININO', 'F', ' f ']) expect(sex(female), female).toBe('female');
    for (const other of ['', 'I', 'Indefinido', 'Outro', 'Não informado', 1, null, undefined, { sexo: 'M' }]) {
      expect(sex(other)).toBeNull();
    }
  });

  it('(ADR-0048) o e-mail: o primeiro válido da lista, em minúsculas; inválido, longo demais ou fora do formato, pulado', () => {
    const email = (emails: unknown) => {
      const answer = withContacts({ emails });
      return answer.matched ? answer.email : undefined;
    };
    expect(email([{ email: 'Primeiro@Exemplo.test' }, { email: 'segundo@exemplo.test' }])).toBe(
      'primeiro@exemplo.test',
    );
    expect(
      email([
        { email: 'sem-arroba' },
        { email: `${'a'.repeat(250)}@exemplo.test` },
        { email: 'linha\nquebrada@exemplo.test' },
        { email: 10 },
        'solto@exemplo.test',
        null,
        { endereco: 'outro@exemplo.test' },
        { email: 'valido@exemplo.test' },
      ]),
    ).toBe('valido@exemplo.test');
    for (const empty of [[], null, undefined, 'x@exemplo.test', [{ email: '' }]]) expect(email(empty)).toBeNull();
    // Os e-mails "adicionados" (cadastrados pela conta na Assertiva) não contam.
    expect(email(undefined)).toBeNull();
    const answer = withContacts({ emailsAdicionados: [{ id: 1, email: 'adicionado@exemplo.test' }] });
    expect(answer.matched && answer.email).toBeNull();
  });

  it('a mãe: limpa e cortada; vazia ou com uma letra, null', () => {
    const mother = (maeNome: unknown) => {
      const answer = answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { nome: NAME, maeNome } } });
      return answer.matched ? answer.motherName : undefined;
    };
    expect(mother(`  ${MOTHER}\n `)).toBe(MOTHER);
    expect(mother('M'.repeat(200))).toHaveLength(150);
    for (const empty of ['', ' ', 'M', null, 10, undefined]) expect(mother(empty)).toBeNull();
  });

  it('sem dadosCadastrais, sem nome ou com nome vazio: CPF não encontrado', () => {
    expect(answerFromAssertiva(CPF, {})).toEqual({ matched: false });
    expect(answerFromAssertiva(CPF, { resposta: {} })).toEqual({ matched: false });
    expect(answerFromAssertiva(CPF, { resposta: { dadosCadastrais: null } })).toEqual({ matched: false });
    expect(answerFromAssertiva(CPF, { resposta: { dadosCadastrais: [] } })).toEqual({ matched: false });
    expect(answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { cpf: CPF, nome: '  ' } } })).toEqual({
      matched: false,
    });
    expect(answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { cpf: CPF } } })).toEqual({ matched: false });
  });

  it('o nome é limpo e cortado; o CPF da resposta pode vir só com dígitos ou como número; lista com um item', () => {
    expect(
      answerFromAssertiva(CPF, {
        resposta: { dadosCadastrais: [{ cpf: 52998224725, nome: ` ${NAME}\u0000\n  Filho `, dataNascimento: null }] },
      }),
    ).toEqual({
      matched: true,
      fullName: `${NAME} Filho`,
      socialName: null,
      birthDate: null,
      situation: null,
      sex: null,
      motherName: null,
      phones: [],
      email: null,
      address: null,
    });
    const long = answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { nome: 'A'.repeat(400) } } });
    expect(long.matched && long.fullName.length).toBe(150);
    // CPF que começa com zero, como número (sem os zeros à esquerda).
    expect(
      answerFromAssertiva('01234567890', { resposta: { dadosCadastrais: { cpf: 1234567890, nome: NAME } } }),
    ).toMatchObject({ matched: true, fullName: NAME });
  });

  it('resposta de outro CPF ou fora do formato: indisponível (nunca preenche com o nome de outra pessoa)', () => {
    expect(() =>
      answerFromAssertiva(CPF, { resposta: { dadosCadastrais: { cpf: '111.444.777-35', nome: NAME } } }),
    ).toThrow(CpfLookupUnavailableError);
    expect(() => answerFromAssertiva(CPF, 'texto')).toThrow(CpfLookupUnavailableError);
    expect(() => answerFromAssertiva(CPF, { resposta: 'texto' })).toThrow(CpfLookupUnavailableError);
  });

  it('a data: dd/mm/aaaa e AAAA-MM-DD; inválida, futura ou antes de 1900 vira null', () => {
    expect(isoBirthDate('21/07/1985')).toBe('1985-07-21');
    expect(isoBirthDate('21/07/1985 00:00:00')).toBe('1985-07-21');
    expect(isoBirthDate('1985-07-21')).toBe('1985-07-21');
    expect(isoBirthDate('1985-07-21T00:00:00')).toBe('1985-07-21');
    for (const invalid of ['31/02/1985', '21/13/1985', '01/01/1899', '01/01/2999', '7/21/1985', '', 'abc', 19850721]) {
      expect(isoBirthDate(invalid), String(invalid)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------- servidor HTTP falso da Assertiva

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

describe('Assertiva: token, consulta e falhas, por um servidor HTTP falso (ADR-0046)', () => {
  let server: Server;
  let baseUrl: string;
  let seen: Seen[];
  let tokenHandler: Handler;
  let cpfHandler: Handler;
  let tokens: number;
  let warn: MockInstance<Logger['warn']>;
  let now: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const url = new URL(req.url ?? '/', 'http://localhost');
        seen.push({
          method: req.method ?? '',
          path: url.pathname,
          query: url.searchParams,
          headers: req.headers,
          body,
        });
        if (url.pathname === '/oauth2/v3/token') tokenHandler(req, body, res);
        else if (url.pathname === '/localize/v3/cpf') cpfHandler(req, body, res);
        else json(res, 404, { erro: 'rota desconhecida' });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  beforeEach(() => {
    seen = [];
    tokens = 0;
    now = 1_000_000;
    tokenHandler = (_req, _body, res) => {
      tokens += 1;
      json(res, 200, { access_token: `${TOKEN}-${String(tokens)}`, token_type: 'Bearer', expires_in: 60, scope: 'x' });
    };
    cpfHandler = (_req, _body, res) => json(res, 200, LOCALIZE);
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    // Nada sensível em nenhum log de aviso da integração.
    const logged = JSON.stringify(warn.mock.calls);
    for (const value of SENSITIVE) expect(logged).not.toContain(value);
    expect(logged).not.toMatch(/token-ficticio/);
    warn.mockRestore();
  });

  const provider = () => new AssertivaCpfLookupProvider(CREDENTIALS, undefined, () => now, baseUrl);
  const cpfCalls = () => seen.filter((s) => s.path === '/localize/v3/cpf');
  const tokenCalls = () => seen.filter((s) => s.path === '/oauth2/v3/token');
  /** A falha esperada, com o motivo fixo e o status; a mensagem não traz nada sensível. */
  async function unavailable(promise: Promise<unknown>, reason: string, status?: number) {
    const error = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CpfLookupUnavailableError);
    const failure = error as CpfLookupUnavailableError;
    expect(failure.reason).toBe(reason);
    expect(failure.status).toBe(status);
    expect(failure.cause).toBeUndefined();
    const text = `${failure.message} ${String(failure.stack)} ${JSON.stringify(failure)}`;
    for (const value of SENSITIVE) expect(text).not.toContain(value);
    expect(text).not.toContain(baseUrl);
  }

  it('o token por HTTP Basic e client_credentials; a consulta com Bearer, o CPF e a finalidade 1', async () => {
    const answer = await provider().lookup({ cpf: CPF }, signal());
    expect(answer).toEqual(FOUND);
    const [token, query] = seen;
    expect(token).toMatchObject({ method: 'POST', path: '/oauth2/v3/token', body: 'grant_type=client_credentials' });
    expect(token!.headers.authorization).toBe(BASIC);
    expect(token!.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(token!.headers['user-agent']).toBe(CPF_LOOKUP_USER_AGENT);
    expect(query).toMatchObject({ method: 'GET', path: '/localize/v3/cpf', body: '' });
    expect(Object.fromEntries(query!.query)).toEqual({ cpf: CPF, idFinalidade: '1' });
    expect(query!.headers.authorization).toBe(`Bearer ${TOKEN}-1`);
    expect(query!.headers['user-agent']).toBe(CPF_LOOKUP_USER_AGENT);
    // Só o CPF sai do servidor: nenhuma data, nome ou dado do cadastro.
    expect(JSON.stringify(seen.map((s) => [s.path, Object.fromEntries(s.query), s.body]))).not.toMatch(/19|nome/i);
    expect(warn).not.toHaveBeenCalled();
  });

  it('o token fica na memória até 10 s antes do expires_in; depois, um novo', async () => {
    const p = provider();
    await p.lookup({ cpf: CPF }, signal());
    now += 49_000;
    await p.lookup({ cpf: CPF }, signal());
    expect(tokenCalls()).toHaveLength(1);
    now += 1_000; // 50 s: dentro da margem de 10 s
    await p.lookup({ cpf: CPF }, signal());
    expect(tokenCalls()).toHaveLength(2);
    expect(cpfCalls().map((c) => c.headers.authorization)).toEqual([
      `Bearer ${TOKEN}-1`,
      `Bearer ${TOKEN}-1`,
      `Bearer ${TOKEN}-2`,
    ]);
  });

  it('prazo curto vale até a metade; sem expires_in, 60 s', async () => {
    tokenHandler = (_req, _body, res) => {
      tokens += 1;
      json(res, 200, tokens === 1 ? { access_token: `${TOKEN}-1`, expires_in: '8' } : { access_token: `${TOKEN}-2` });
    };
    const p = provider();
    await p.lookup({ cpf: CPF }, signal());
    now += 3_999;
    await p.lookup({ cpf: CPF }, signal());
    expect(tokenCalls()).toHaveLength(1);
    now += 1;
    await p.lookup({ cpf: CPF }, signal());
    expect(tokenCalls()).toHaveLength(2);
    now += 49_999;
    await p.lookup({ cpf: CPF }, signal());
    expect(tokenCalls()).toHaveLength(2);
  });

  it('consultas ao mesmo tempo esperam o mesmo token', async () => {
    const p = provider();
    await Promise.all([1, 2, 3].map(() => p.lookup({ cpf: CPF }, signal())));
    expect(tokenCalls()).toHaveLength(1);
    expect(cpfCalls()).toHaveLength(3);
  });

  it('no 401 da consulta, renova o token uma vez e repete a consulta uma vez', async () => {
    cpfHandler = (req, _body, res) =>
      req.headers.authorization === `Bearer ${TOKEN}-1`
        ? json(res, 401, { erro: 'expirado' })
        : json(res, 200, LOCALIZE);
    const answer = await provider().lookup({ cpf: CPF }, signal());
    expect(answer).toMatchObject({ matched: true, fullName: NAME });
    expect(tokenCalls()).toHaveLength(2);
    expect(cpfCalls()).toHaveLength(2);
  });

  it('401 de novo depois de renovar: indisponível, sem terceira tentativa', async () => {
    cpfHandler = (_req, _body, res) => json(res, 401, { erro: 'recusado' });
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'consulta recusada', 401);
    expect(tokenCalls()).toHaveLength(2);
    expect(cpfCalls()).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(
      { reason: 'consulta recusada', status: 401 },
      'Consulta de CPF na Assertiva indisponível',
    );
  });

  it('token recusado (400, 401, 403) ou fora do formato: indisponível, sem consultar', async () => {
    for (const status of [400, 401, 403]) {
      tokenHandler = (_req, _body, res) => json(res, status, { error: 'access_denied' });
      await unavailable(provider().lookup({ cpf: CPF }, signal()), 'token recusado', status);
    }
    tokenHandler = (_req, _body, res) => json(res, 200, { token_type: 'Bearer' });
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'token fora do formato esperado');
    expect(cpfCalls()).toHaveLength(0);
  });

  it('404 e resposta sem dadosCadastrais: não encontrado', async () => {
    cpfHandler = (_req, _body, res) => json(res, 404, { mensagem: 'não encontrado' });
    expect(await provider().lookup({ cpf: CPF }, signal())).toEqual({ matched: false });
    cpfHandler = (_req, _body, res) => json(res, 200, { cabecalho: {}, resposta: { telefones: [] } });
    expect(await provider().lookup({ cpf: CPF }, signal())).toEqual({ matched: false });
  });

  it('400, 403, 422 e 5xx: indisponível, sem repetir a consulta (cada uma pode ser cobrada)', async () => {
    for (const status of [400, 403, 422, 500, 502, 503]) {
      seen = [];
      cpfHandler = (_req, _body, res) => json(res, status, { mensagem: `erro com ${CPF} e ${NAME}` });
      await unavailable(provider().lookup({ cpf: CPF }, signal()), 'consulta recusada', status);
      expect(cpfCalls(), String(status)).toHaveLength(1);
    }
  });

  it('resposta que não é JSON, de outro CPF ou fora do formato: indisponível', async () => {
    cpfHandler = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html>${CPF} ${NAME}</html>`);
    };
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'resposta que não é JSON');
    cpfHandler = (_req, _body, res) =>
      json(res, 200, { resposta: { dadosCadastrais: { cpf: '11144477735', nome: NAME } } });
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'resposta de outro CPF');
    cpfHandler = (_req, _body, res) => json(res, 200, [1, 2]);
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'resposta fora do formato esperado');
  });

  it('tempo esgotado no token ou na consulta: indisponível, sem nova tentativa', async () => {
    cpfHandler = () => undefined; // nunca responde
    await unavailable(provider().lookup({ cpf: CPF }, AbortSignal.timeout(150)), 'tempo esgotado');
    expect(cpfCalls()).toHaveLength(1);
    tokenHandler = () => undefined;
    await unavailable(provider().lookup({ cpf: CPF }, AbortSignal.timeout(150)), 'tempo esgotado');
    expect(warn).toHaveBeenCalledWith({ reason: 'tempo esgotado' }, 'Consulta de CPF na Assertiva indisponível');
  });

  it('fora do ar (conexão recusada): indisponível, sem a URL nem a causa', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const p = new AssertivaCpfLookupProvider(CREDENTIALS, undefined, () => now, `http://127.0.0.1:${String(port)}`);
    await unavailable(p.lookup({ cpf: CPF }, signal()), 'falha de rede');
  });

  it('redirecionamento não é seguido (o CPF e o token não vão para outro endereço)', async () => {
    cpfHandler = (_req, _body, res) => {
      res.writeHead(302, { location: 'http://127.0.0.1:1/roubo' });
      res.end();
    };
    await unavailable(provider().lookup({ cpf: CPF }, signal()), 'falha de rede');
    expect(cpfCalls()).toHaveLength(1);
  });

  it('o endereço padrão é o da Assertiva, por HTTPS', () => {
    expect(ASSERTIVA_BASE_URL).toBe('https://api.assertivasolucoes.com.br');
  });
});
