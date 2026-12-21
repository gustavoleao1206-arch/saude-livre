import { describe, expect, it } from 'vitest';
import { distributionXsdErrors, eventXml, noteKey, noteXml } from '../../../../test/support/distribution-fixture.js';
import {
  distributionPath,
  readDistributedDocument,
  readDistributionReply,
  retryAfterSeconds,
  serviceDescriptionOf,
  serviceNotePayable,
  serviceNoteTaxes,
} from './adn-distribution.js';
import { gzipBase64 } from './sefin-api.js';

// Tudo sintético: CNPJs e CPFs de teste.
const NOSSO = '11222333000181';
const FORNECEDOR = '99888777000166';
const CPF = '12345678909';
const now = new Date('2026-12-18T12:00:00Z');

const ler = (xml: string, accessKey: string | null, cnpj = NOSSO) =>
  readDistributedDocument(
    { nsu: 1n, accessKey, type: 'NFSE', payload: gzipBase64(xml), generatedAt: new Date('2026-12-12T00:00:00Z') },
    cnpj,
  );

describe('o que se paga da NFS-e recebida (ADR-0054 §13)', () => {
  const recebida = (competence: string, ibsCbs?: { cbs: string; ibs: string; total: string }) => {
    const nota = noteXml({
      number: 30,
      provider: { cnpj: FORNECEDOR, name: 'Limpeza de Teste' },
      taker: { cnpj: NOSSO },
      amount: '1000.00',
      net: '950.00',
      competence,
      ...(ibsCbs ? { ibsCbs } : {}),
    });
    expect(distributionXsdErrors(nota.xml, 'NFSe_v1.01.xsd')).toBe('');
    return serviceNotePayable(nota.xml, { competence, amount: '1000.00', netAmount: '950.00' });
  };

  it('até 2026, o líquido; de 2027 em diante, o total com a CBS e o IBS por fora', () => {
    const total = { cbs: '10.00', ibs: '1.00', total: '961.00' };
    const semRetencao = (amount: string) => ({ amount, withholdings: [] });
    expect(recebida('2026-12-10', { ...total, total: '950.00' })).toEqual(semRetencao('950.00'));
    expect(recebida('2027-01-10', total)).toEqual(semRetencao('961.00'));
    // Sem o grupo novo, ou com um total menor que o líquido, vale o líquido.
    expect(recebida('2027-01-10')).toEqual(semRetencao('950.00'));
    expect(recebida('2027-01-10', { ...total, total: '10.00' })).toEqual(semRetencao('950.00'));
    expect(serviceNotePayable('<quebrado', { competence: '2027-01-10', amount: '7.00', netAmount: null })).toEqual(
      semRetencao('7.00'),
    );
  });

  /** ADR-0057 §5: uma nota de R$ 1.000,00 com o líquido e as retenções informados. */
  const retida = (net: string, over: Partial<Parameters<typeof noteXml>[0]>, competence = '2026-12-10') => {
    const nota = noteXml({
      number: 32,
      provider: { cnpj: FORNECEDOR, name: 'Limpeza de Teste' },
      taker: { cnpj: NOSSO },
      amount: '1000.00',
      net,
      competence,
      ...over,
    });
    expect(distributionXsdErrors(nota.xml, 'NFSe_v1.01.xsd')).toBe('');
    const { amount, withholdings } = serviceNotePayable(nota.xml, { competence, amount: '1000.00', netAmount: net });
    return [amount, ...withholdings.map((w) => `${w.tax} ${w.amount}`)];
  };
  const contribuicoes = (code: string, total: string) =>
    `<piscofins><CST>01</CST><tpRetPisCofins>${code}</tpRetPisCofins></piscofins><vRetCSLL>${total}</vRetCSLL>`;

  it('as retenções da nota viram a parte retida da conta; o bruto é o líquido mais o retido', () => {
    expect(retida('950.00', { iss: '50.00', retention: 2 })).toEqual(['1000.00', 'iss 50.00']);
    // ISS não retido não entra; o IRRF e o INSS, sim.
    const federais = '<vRetCP>110.00</vRetCP><vRetIRRF>15.00</vRetIRRF>';
    expect(retida('875.00', { iss: '50.00', federal: federais, totalRetained: '125.00' })).toEqual([
      '1000.00',
      'irrf 15.00',
      'inss 110.00',
    ]);
  });

  it('o campo da CSLL soma as contribuições: o código diz quais, e os percentuais da lei dividem', () => {
    const tudo = ['1000.00', 'csll 10.00', 'pis 6.50', 'cofins 30.00'];
    expect(retida('953.50', { federal: contribuicoes('3', '46.50') })).toEqual(tudo);
    expect(retida('963.50', { federal: contribuicoes('4', '36.50') })).toEqual(['1000.00', 'pis 6.50', 'cofins 30.00']);
    expect(retida('990.00', { federal: contribuicoes('8', '10.00') })).toEqual(['1000.00', 'csll 10.00']);
    // O código antigo não fala da CSLL: o percentual da soma mostra se ela veio junto.
    expect(retida('953.50', { federal: contribuicoes('1', '46.50') })).toEqual(tudo);
    expect(retida('963.50', { federal: contribuicoes('1', '36.50') })).toEqual(['1000.00', 'pis 6.50', 'cofins 30.00']);
    expect(retida('990.00', { federal: contribuicoes('1', '10.00') })).toEqual(['1000.00', 'csll 10.00']);
  });

  it('retenção que não fecha com a nota fica de fora, e a conta nasce pelo líquido', () => {
    const irrf = '<vRetIRRF>15.00</vRetIRRF>';
    expect(retida('985.00', { federal: irrf, totalRetained: '20.00' })).toEqual(['985.00']);
    expect(retida('990.00', { federal: irrf })).toEqual(['990.00']);
    // Em 2027 o líquido é o total com a CBS e o IBS por fora.
    expect(
      retida(
        '985.00',
        { federal: irrf, totalRetained: '15.00', ibsCbs: { cbs: '10.00', ibs: '1.00', total: '996.00' } },
        '2027-01-10',
      ),
    ).toEqual(['1011.00', 'irrf 15.00']);
  });
});

describe('a CBS e o IBS da NFS-e recebida (ADR-0054 §14)', () => {
  const impostos = (input: Partial<Parameters<typeof noteXml>[0]>) =>
    serviceNoteTaxes(noteXml({ number: 31, provider: { cnpj: FORNECEDOR }, taker: { cnpj: NOSSO }, ...input }).xml);

  it('lê o destacado na nota e o regime do prestador; o que falta é nulo, nunca zero', () => {
    const ibsCbs = { cbs: '10.00', ibs: '1.00', total: '961.00' };
    expect(impostos({ ibsCbs })).toEqual({ cbs: '10.00', ibs: '1.00', simples: false });
    expect(impostos({ simples: 2 })).toEqual({ cbs: null, ibs: null, simples: true });
    expect(impostos({ simples: 3 })).toEqual({ cbs: null, ibs: null, simples: true });
    expect(serviceNoteTaxes('<quebrado')).toEqual({ cbs: null, ibs: null, simples: false });
  });
});

describe('distribuição do ADN: o documento (ADR-0050)', () => {
  it('nota emitida para uma pessoa: o CPF sai mascarado, e o documento segue o XSD oficial', () => {
    const nota = noteXml({
      number: 12,
      provider: { cnpj: NOSSO, name: 'Clínica de Teste' },
      taker: { cpf: CPF, name: 'Maria  de\n Teste' },
      amount: '580.00',
      iss: '17.40',
      description: 'Vacina de teste',
    });
    expect(distributionXsdErrors(nota.xml, 'NFSe_v1.01.xsd')).toBe('');
    const lida = ler(nota.xml, nota.accessKey);
    expect(lida).toMatchObject({
      kind: 'note',
      role: 'issued',
      number: '12',
      accessKey: nota.accessKey,
      issuedAt: new Date('2026-12-10T12:30:00Z'),
      competence: '2026-12-10',
      counterparty: { kind: 'person', name: 'Maria de Teste', document: '•••.•••.•••-09' },
      serviceCode: '040303',
      amount: '580.00',
      issAmount: '17.40',
      issWithheld: false,
      netAmount: '580.00',
    });
    const { xml: _, ...semXml } = lida as { xml: string };
    expect(JSON.stringify(semXml)).not.toContain(CPF);
    expect(serviceDescriptionOf(nota.xml)).toBe('Vacina de teste');
  });

  it('nota recebida: o prestador vem do emitente, com o ISS retido por nós', () => {
    const nota = noteXml({
      number: 900,
      provider: { cnpj: FORNECEDOR, name: 'Limpeza & Cia' },
      taker: { cnpj: NOSSO },
      retention: 2,
      net: '294.00',
    });
    expect(distributionXsdErrors(nota.xml, 'NFSe_v1.01.xsd')).toBe('');
    expect(ler(nota.xml, nota.accessKey)).toMatchObject({
      kind: 'note',
      role: 'received',
      counterparty: { kind: 'company', name: 'Limpeza & Cia', document: FORNECEDOR },
      issWithheld: true,
      netAmount: '294.00',
    });
  });

  it('intermediário, nota de outra filial, sem tomador e serviço do exterior emitido pelo tomador', () => {
    const intermediada = noteXml({
      number: 1,
      provider: { cnpj: FORNECEDOR },
      taker: { cpf: CPF },
      intermediary: { cnpj: NOSSO },
    });
    expect(ler(intermediada.xml, intermediada.accessKey)).toMatchObject({ role: 'intermediary' });

    // A mesma raiz não é o mesmo CNPJ: a nota da filial não vira nota nossa.
    const filial = noteXml({ number: 2, provider: { cnpj: '11222333000262' }, taker: { cnpj: FORNECEDOR } });
    expect(ler(filial.xml, filial.accessKey)).toMatchObject({ role: 'other' });

    const semTomador = noteXml({ number: 3, provider: { cnpj: NOSSO } });
    expect(ler(semTomador.xml, semTomador.accessKey)).toMatchObject({
      role: 'issued',
      counterparty: { kind: 'unidentified', name: null, document: null },
    });

    // Emitida por NÓS, como tomador: continua recebida, e o nome do prestador não vira o nosso.
    const exterior = noteXml({
      number: 4,
      emitter: { cnpj: NOSSO, name: 'Clínica de Teste' },
      provider: { foreign: true, name: 'Foreign Services' },
      taker: { cnpj: NOSSO },
    });
    expect(distributionXsdErrors(exterior.xml, 'NFSe_v1.01.xsd')).toBe('');
    expect(ler(exterior.xml, exterior.accessKey)).toMatchObject({
      role: 'received',
      counterparty: { kind: 'foreign', name: 'Foreign Services', document: null },
    });
  });

  it('CNPJ alfanumérico e prefixo de namespace também são lidos', () => {
    const alfa = '12ABC34501DE35';
    const nota = noteXml({ number: 5, provider: { cnpj: alfa, name: 'Alfa' }, taker: { cnpj: NOSSO }, prefix: 'nf' });
    expect(nota.xml.startsWith('<nf:NFSe xmlns:nf=')).toBe(true);
    expect(ler(nota.xml, nota.accessKey)).toMatchObject({
      role: 'received',
      accessKey: noteKey(alfa, 5),
      counterparty: { document: alfa },
    });
  });

  it('evento: o código, a nota e a data; código desconhecido continua evento', () => {
    const chave = noteKey(NOSSO, 12);
    const cancelamento = eventXml('101101', chave, NOSSO);
    expect(distributionXsdErrors(cancelamento, 'evento_v1.01.xsd')).toBe('');
    expect(ler(cancelamento, chave)).toMatchObject({
      kind: 'event',
      code: '101101',
      accessKey: chave,
      at: new Date('2026-12-11T13:00:00Z'),
    });
    expect(ler(eventXml('999999', chave, NOSSO), null)).toMatchObject({ kind: 'event', code: '999999' });
  });

  it('nota e evento da v1.02: a chave com a série da DPS e letras (NT 009, item 2.17)', () => {
    const nota = noteXml({ number: 8, provider: { cnpj: FORNECEDOR }, taker: { cnpj: NOSSO }, layout: '1.02' });
    expect(nota.accessKey).toBe(`270430222${FORNECEDOR}0000000000008261200001K7ZB7`);
    expect(distributionXsdErrors(nota.xml, 'NFSe_v1.02.xsd')).toBe('');
    expect(ler(nota.xml, nota.accessKey)).toMatchObject({ kind: 'note', role: 'received', accessKey: nota.accessKey });
    const cancelamento = eventXml('101101', nota.accessKey, FORNECEDOR, undefined, '1.02');
    expect(distributionXsdErrors(cancelamento, 'evento_v1.02.xsd')).toBe('');
    expect(ler(cancelamento, nota.accessKey)).toMatchObject({ kind: 'event', accessKey: nota.accessKey });
    // Letras só nos 4 caracteres sorteados: no número da nota a chave continua inválida.
    const errada = nota.accessKey.replace('0000000000008', '000000000000A');
    expect(ler(nota.xml.replace(nota.accessKey, errada), null).kind).toBe('unreadable');
  });

  it('o que não é lido vira documento ilegível com o conteúdo, sem lançar', () => {
    const nota = noteXml({ number: 6, provider: { cnpj: NOSSO } });
    const outra = noteKey(NOSSO, 7);
    // A chave do envelope não é a do XML.
    expect(ler(nota.xml, outra)).toEqual({ kind: 'unreadable', xml: nota.xml, accessKey: outra });
    expect(ler(nota.xml.replace(/<vServ>.*?<\/vServ>/, '<vServ>abc</vServ>'), null).kind).toBe('unreadable');
    expect(ler('<CNC/>', null)).toEqual({ kind: 'unreadable', xml: '<CNC/>', accessKey: null });
    expect(
      readDistributedDocument(
        { nsu: 1n, accessKey: 'x', type: 'NFSE', payload: 'isto não é gzip', generatedAt: null },
        NOSSO,
      ),
    ).toEqual({ kind: 'unreadable', xml: 'isto não é gzip', accessKey: null });
    expect(serviceDescriptionOf('não é xml')).toBeNull();
  });
});

describe('distribuição do ADN: a resposta (ADR-0050)', () => {
  const esperado = { after: 10n, environment: 'homologation', now } as const;
  const corpo = (extra: Record<string, unknown>) => ({
    StatusProcessamento: 'DOCUMENTOS_LOCALIZADOS',
    LoteDFe: [],
    Erros: [],
    TipoAmbiente: 'HOMOLOGACAO',
    ...extra,
  });
  const item = (NSU: unknown) => ({ NSU, ChaveAcesso: null, TipoDocumento: 'NFSE', ArquivoXml: 'x' });
  const ler = (status: number, body: unknown, retryAfter: string | null = null) =>
    readDistributionReply({ status, body, retryAfter }, esperado);

  it('pede o lote a partir do último NSU, com o CNPJ inteiro', () => {
    expect(distributionPath(0n, NOSSO)).toBe(`/contribuintes/DFe/0?cnpjConsulta=${NOSSO}&lote=true`);
  });

  it('documentos em ordem de NSU, sem os que já passaram', () => {
    const lido = ler(200, corpo({ LoteDFe: [item(13), item('11'), item(10)] }));
    expect(lido.kind === 'documents' && lido.items.map((i) => i.nsu)).toEqual([11n, 13n]);
    expect(lido.kind === 'documents' && lido.last).toBe(13n);
  });

  it('o fim da fila é 404 com E2220, e não uma falha; 404 sem o corpo do ADN é falha', () => {
    const vazio = corpo({ StatusProcessamento: 'NENHUM_DOCUMENTO_LOCALIZADO', Erros: [{ Codigo: 'E2220' }] });
    expect(ler(404, vazio)).toEqual({ kind: 'empty' });
    expect(ler(404, null)).toMatchObject({ kind: 'unavailable', code: 'http_404' });
  });

  it('certificado ou autorização recusados param a busca, mesmo com a situação de sucesso', () => {
    const erro = (Codigo: string) => corpo({ Erros: [{ Codigo, Descricao: `CNPJ ${NOSSO} sem acesso` }] });
    expect(ler(200, erro('E2245'))).toEqual({ kind: 'blocked', code: 'E2245' });
    expect(ler(400, erro('E2213'))).toEqual({ kind: 'blocked', code: 'E2213' });
    expect(ler(403, null)).toEqual({ kind: 'blocked', code: 'http_403' });
    expect(ler(496, null)).toEqual({ kind: 'blocked', code: 'http_496' });
  });

  it('nota de outro ambiente nunca entra', () => {
    expect(ler(200, corpo({ TipoAmbiente: 'PRODUCAO', LoteDFe: [item(11)] }))).toEqual({
      kind: 'blocked',
      code: 'ambiente_divergente',
    });
  });

  it('falhas passageiras, recusa sem código e lote que não avança esperam e tentam de novo', () => {
    expect(ler(429, null, '120')).toEqual({ kind: 'unavailable', code: 'http_429', retryAfterSeconds: 120 });
    expect(ler(503, null)).toMatchObject({ kind: 'unavailable', code: 'http_503', retryAfterSeconds: null });
    expect(ler(500, corpo({ Erros: [{ Codigo: 'E999' }] }))).toMatchObject({ kind: 'unavailable' });
    expect(ler(400, corpo({ StatusProcessamento: 'REJEICAO' }))).toMatchObject({
      kind: 'unavailable',
      code: 'http_400',
    });
    expect(ler(200, corpo({ StatusProcessamento: 'REJEICAO' }))).toMatchObject({ kind: 'unavailable' });
    expect(ler(200, corpo({ LoteDFe: [item(10), item(3)] }))).toMatchObject({ code: 'lote_sem_avanco' });
    // Um documento sem NSU não é pulado calado.
    expect(ler(200, corpo({ LoteDFe: [item(11), item(null)] }))).toMatchObject({ code: 'lote_invalido' });
    expect(ler(200, corpo({ LoteDFe: [item(2 ** 53)] }))).toMatchObject({ code: 'lote_invalido' });
  });

  it('Retry-After em segundos ou em data', () => {
    expect(retryAfterSeconds('30', now)).toBe(30);
    expect(retryAfterSeconds('Fri, 18 Dec 2026 12:01:00 GMT', now)).toBe(60);
    expect(retryAfterSeconds('Fri, 18 Dec 2026 11:00:00 GMT', now)).toBe(0);
    expect(retryAfterSeconds('depois', now)).toBeNull();
    expect(retryAfterSeconds(null, now)).toBeNull();
  });
});
