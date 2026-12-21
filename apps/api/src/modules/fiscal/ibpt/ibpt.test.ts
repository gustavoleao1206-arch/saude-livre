import { describe, expect, it, vi } from 'vitest';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { ibptRetryMs } from './fiscal-ibpt.service.js';
import { quoteFromCsv } from './ibpt-csv.js';
import { HttpIbptProvider, IBPT_USER_AGENT, ibptDate, IbptError, quoteFromApi } from './ibpt-provider.js';
import { ibptCoveredUntil, type IbptRateRow, ibptRateOn, ibptStatusOf, ibptTargetOf } from './ibpt-rates.js';

/** Percentuais sintéticos (11,11 e 2,22): não são os da tabela oficial. */
const TOKEN = 'token-ficticio-do-teste';
const pedido = { token: TOKEN, cnpj: '11222333000181', serviceCode: '123019900', uf: 'AL' as const };
const servico = (extra: object = {}) => ({
  Codigo: '123019900',
  UF: 'AL',
  Descricao: 'Serviço de teste',
  Tipo: '1',
  Nacional: 11.11,
  Estadual: 0,
  Municipal: 2.22,
  Importado: 33.33,
  VigenciaInicio: '01/12/2026',
  VigenciaFim: '31/12/2026',
  Chave: 'ABC123',
  Versao: '26.2.D',
  Fonte: 'IBPT',
  ...extra,
});
const resposta = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const motivo = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(IbptError);
    return (error as IbptError).reason;
  }
  return 'sem erro';
};
const motivoDe = (payload: unknown) => motivo(Promise.resolve().then(() => quoteFromApi(pedido, payload)));

/** O serviço como a API devolve de verdade: um objeto só, com o valor calculado que não usamos. */
const servicoReal = (extra: object = {}) =>
  servico({
    Fonte: 'IBPT/empresometro.com.br',
    Valor: 1,
    ValorTributoNacional: 0.11,
    ValorTributoEstadual: 0,
    ValorTributoImportado: 0.33,
    ValorTributoMunicipal: 0.02,
    ...extra,
  });
const servicoVazio = {
  Codigo: null,
  UF: null,
  Descricao: null,
  Tipo: null,
  Nacional: 0,
  Estadual: 0,
  Municipal: 0,
  Importado: 0,
  VigenciaInicio: null,
  VigenciaFim: null,
  Chave: null,
  Versao: null,
  Fonte: null,
  Valor: 1,
};

describe('IBPT: leitura da resposta', () => {
  it('lê o objeto único que a API devolve (o Swagger promete uma lista)', () => {
    expect(quoteFromApi(pedido, servicoReal())).toEqual(quoteFromApi(pedido, [servico()]));
    expect(quoteFromApi(pedido, servicoReal())).toMatchObject({ federal: '11.11', municipal: '2.22' });
  });

  it('serviço vazio, com 200: o código não está na tabela; o zero nunca vira percentual', async () => {
    for (const vazio of [servicoVazio, { ...servicoVazio, Codigo: '', UF: '', Versao: '' }, [servicoVazio]]) {
      expect(await motivoDe(vazio)).toBe('code_not_found');
    }
    // Vazio pela metade não é "código ausente": é resposta estranha.
    for (const estranho of [
      { ...servicoVazio, Nacional: 11.11 },
      { ...servicoVazio, Codigo: '123019900' },
    ]) {
      expect(await motivoDe(estranho)).toBe('invalid_response');
    }
  });

  it('lê a linha do código e do estado, com 2 casas; a alíquota de importado não entra', () => {
    expect(quoteFromApi(pedido, [servico({ UF: 'SP', Nacional: 99 }), servico()])).toEqual({
      serviceCode: '123019900',
      uf: 'AL',
      federal: '11.11',
      state: '0.00',
      municipal: '2.22',
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      tableVersion: '26.2.D',
      tableKey: 'ABC123',
    });
  });

  it('nunca aproveita linha incompleta: zerada, fora de 0 a 100, sem vigência, sem versão ou de outro código', async () => {
    expect(await motivoDe([])).toBe('code_not_found');
    for (const ruim of [
      { Nacional: 0, Estadual: 0, Municipal: 0 },
      { Nacional: 0 },
      { Nacional: 101 },
      { Municipal: -1 },
      { Nacional: null },
      { VigenciaFim: '' },
      { VigenciaInicio: '31/02/2026' },
      { VigenciaInicio: '01/01/2027' },
      { Versao: '' },
      { Versao: '<b>26</b>' },
      { Codigo: '123011900' },
      { UF: 'SP' },
    ]) {
      expect(await motivoDe([servico(ruim)]), JSON.stringify(ruim)).toBe('invalid_response');
      expect(await motivoDe(servicoReal(ruim)), JSON.stringify(ruim)).toBe('invalid_response');
    }
    for (const payload of [null, {}, 'texto', { erro: 'x' }]) expect(await motivoDe(payload)).toBe('invalid_response');
  });

  it('datas no formato brasileiro ou ISO, com ou sem hora', () => {
    expect(ibptDate('31/12/2026')).toBe('2026-12-31');
    expect(ibptDate('31/12/2026 00:00:00')).toBe('2026-12-31');
    expect(ibptDate('2026-12-31T00:00:00')).toBe('2026-12-31');
    expect(ibptDate('12/31/2026')).toBeNull();
    expect(ibptDate('amanhã')).toBeNull();
  });
});

describe('IBPT: cliente da API', () => {
  it('manda só o token, o CNPJ, o NBS e o estado; o resto é genérico; não segue redirecionamento', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(resposta(200, servicoReal()));
    expect(await new HttpIbptProvider(fetchFn).quote(pedido)).toMatchObject({ tableVersion: '26.2.D' });
    const [url, init] = fetchFn.mock.calls[0]!;
    const u = new URL(url as string);
    expect(u.origin + u.pathname).toBe('https://apidoni.ibpt.org.br/api/v1/servicos');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      token: TOKEN,
      cnpj: '11222333000181',
      codigo: '123019900',
      uf: 'AL',
      descricao: 'SERVICO',
      unidadeMedida: 'UN',
      valor: '1',
    });
    expect(init).toMatchObject({ redirect: 'error', headers: { 'user-agent': IBPT_USER_AGENT } });
  });

  it.each([
    [401, 'token_rejected'],
    [403, 'token_rejected'],
    [404, 'code_not_found'],
    [400, 'invalid_response'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ])('status %i vira %s', async (status, esperado) => {
    const provider = new HttpIbptProvider(() => Promise.resolve(resposta(status, [servico()])));
    expect(await motivo(provider.quote(pedido))).toBe(esperado);
  });

  it('queda, corpo que não é JSON ou grande demais; o erro nunca leva a URL, o token nem a causa', async () => {
    const queda = new HttpIbptProvider(() => Promise.reject(new TypeError(`falhou em https://x/?token=${TOKEN}`)));
    const erro = await queda.quote(pedido).then(
      () => null,
      (e: unknown) => e as IbptError,
    );
    expect(erro).toMatchObject({ reason: 'unavailable' });
    expect(`${erro!.message} ${erro!.stack} ${JSON.stringify(erro)}`).not.toContain(TOKEN);
    expect(erro!.cause).toBeUndefined();
    expect(await motivo(new HttpIbptProvider(() => Promise.resolve(new Response('<html>'))).quote(pedido))).toBe(
      'invalid_response',
    );
    const grande = new HttpIbptProvider(() => Promise.resolve(new Response(' '.repeat(300_000))));
    expect(await motivo(grande.quote(pedido))).toBe('invalid_response');
  });
});

describe('IBPT: tabela CSV', () => {
  const CABECALHO =
    'codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte';
  const linha = (codigo = '123019900', tipo = '1', federal = '11.11', fim = '31/12/2026') =>
    `${codigo};;${tipo};"Serviço; com ponto e vírgula";${federal};33.33;0.00;2.22;01/12/2026;${fim};ABC123;26.2.D;IBPT`;
  const ler = (...linhas: string[]) =>
    quoteFromCsv(Buffer.from([CABECALHO, ...linhas].join('\r\n')), '123019900', 'AL');
  const codigoDe = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error instanceof ProblemException ? error.code : String(error);
    }
    return 'sem erro';
  };

  it('acha a linha do NBS entre NCM, NBS e LC 116, com ponto ou vírgula, em UTF-8 ou Windows-1252', () => {
    const esperado = { federal: '11.11', municipal: '2.22', validTo: '2026-12-31', tableVersion: '26.2.D' };
    expect(ler(linha('22021000', '0'), linha('0403', '2'), linha())).toMatchObject(esperado);
    expect(ler(linha('123019900', '1', '11,11'))).toMatchObject(esperado);
    const latin1 = Buffer.from([CABECALHO, linha()].join('\n'), 'latin1');
    expect(quoteFromCsv(latin1, '123019900', 'AL')).toMatchObject(esperado);
  });

  it('recusa o que não é a tabela, o código ausente, a linha repetida e o percentual vazio ou zerado', () => {
    expect(codigoDe(() => ler(linha('123011900')))).toBe('fiscal.ibpt_code_not_found');
    // O mesmo número como NCM (tipo 0) não é o serviço.
    expect(codigoDe(() => ler(linha('123019900', '0')))).toBe('fiscal.ibpt_code_not_found');
    expect(codigoDe(() => ler(linha(), linha()))).toBe('fiscal.ibpt_file_invalid');
    expect(codigoDe(() => ler(linha('123019900', '1', '')))).toBe('fiscal.ibpt_file_invalid');
    expect(codigoDe(() => ler(linha('123019900', '1', '0.00')))).toBe('fiscal.ibpt_file_invalid');
    expect(codigoDe(() => quoteFromCsv(Buffer.from('a;b\n1;2'), '123019900', 'AL'))).toBe('fiscal.ibpt_file_invalid');
    expect(codigoDe(() => quoteFromCsv(Buffer.from('sem separador'), '123019900', 'AL'))).toBe(
      'fiscal.ibpt_file_invalid',
    );
  });
});

describe('IBPT: qual tabela vale', () => {
  const tabela = (de: string, ate: string, id = de) =>
    ({ id, source: 'api', validFrom: new Date(de), validTo: new Date(ate) }) as unknown as IbptRateRow;

  it('a situação pela vigência: vigente, perto de vencer, vencida ou sem tabela', () => {
    const dezembro = tabela('2026-12-01', '2026-12-31');
    expect(ibptStatusOf([dezembro], '2026-12-10')).toBe('valid');
    expect(ibptStatusOf([dezembro], '2026-12-23')).toBe('valid');
    expect(ibptStatusOf([dezembro], '2026-12-24')).toBe('expiring');
    expect(ibptStatusOf([dezembro], '2026-12-31')).toBe('expiring');
    expect(ibptStatusOf([dezembro], '2027-01-01')).toBe('expired');
    expect(ibptStatusOf([dezembro], '2026-11-30')).toBe('missing');
    expect(ibptStatusOf([], '2026-12-10')).toBe('missing');
  });

  it('com a próxima já carregada, não avisa; com buraco entre elas, avisa', () => {
    const dezembro = tabela('2026-12-01', '2026-12-31');
    expect(ibptCoveredUntil([tabela('2027-01-01', '2027-01-31'), dezembro], '2026-12-30')).toBe('2027-01-31');
    expect(ibptStatusOf([tabela('2027-01-01', '2027-01-31'), dezembro], '2026-12-30')).toBe('valid');
    expect(ibptStatusOf([tabela('2027-01-02', '2027-01-31'), dezembro], '2026-12-30')).toBe('expiring');
  });

  it('na data, vale a primeira da ordem (a manual, depois a mais nova) que cobre o dia', () => {
    const [a, b] = [tabela('2026-12-10', '2026-12-31', 'a'), tabela('2026-12-01', '2026-12-31', 'b')];
    expect(ibptRateOn([a, b], '2026-12-15')!.id).toBe('a');
    expect(ibptRateOn([a, b], '2026-12-05')!.id).toBe('b');
    expect(ibptRateOn([a, b], '2027-01-01')).toBeNull();
  });

  it('só consulta com o NBS e o município do CNPJ preenchidos', () => {
    expect(ibptTargetOf({ nbsCode: '123019900', municipalityCode: '2704302' })).toEqual({
      serviceCode: '123019900',
      uf: 'AL',
    });
    expect(ibptTargetOf({ nbsCode: null, municipalityCode: '2704302' })).toBeNull();
    expect(ibptTargetOf({ nbsCode: '123019900', municipalityCode: null })).toBeNull();
    expect(ibptTargetOf(null)).toBeNull();
  });

  it('a espera depois da falha cresce até 24 h; token recusado e código ausente esperam 24 h', () => {
    const horas = (n: number) => ibptRetryMs('unavailable', n) / 3_600_000;
    expect([1, 2, 3, 4, 5, 6, 50].map(horas)).toEqual([1, 2, 4, 8, 16, 24, 24]);
    expect(ibptRetryMs('token_rejected', 1) / 3_600_000).toBe(24);
  });
});
