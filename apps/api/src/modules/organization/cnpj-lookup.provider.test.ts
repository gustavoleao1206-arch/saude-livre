import { describe, expect, it, vi } from 'vitest';
import {
  BrasilApiCnpjLookupProvider,
  cardFromBrasilApi,
  CnpjLookupUnavailableError,
  CnpjNotFoundError,
  DisabledCnpjLookupProvider,
  SimulatedCnpjLookupProvider,
} from './cnpj-lookup.provider.js';

/** Resposta sintética no formato da BrasilAPI (dados fictícios), com o QSA, o telefone e o e-mail que não se guardam. */
const PAYLOAD = {
  cnpj: '11222333000181',
  razao_social: 'CLINICA FICTICIA DE VACINAS LTDA',
  nome_fantasia: 'VACINAS FICTICIAS',
  descricao_tipo_de_logradouro: 'RUA',
  logradouro: 'DAS FLORES',
  numero: '100',
  complemento: 'SALA 2',
  bairro: 'CENTRO',
  cep: 57000000,
  municipio: 'MACEIO',
  uf: 'al',
  cnae_fiscal: 8630506,
  cnae_fiscal_descricao: 'Serviços de vacinação e imunização humana',
  cnaes_secundarios: [
    { codigo: 4771701, descricao: 'Comércio varejista de produtos farmacêuticos' },
    { codigo: 0, descricao: '' },
  ],
  descricao_situacao_cadastral: 'ATIVA',
  data_situacao_cadastral: '2020-01-02',
  data_inicio_atividade: '2019-12-30',
  natureza_juridica: 'Sociedade Empresária Limitada',
  porte: 'MICRO EMPRESA',
  ddd_telefone_1: '8299999999',
  email: 'contato@exemplo.test',
  qsa: [{ nome_socio: 'PESSOA FICTICIA', cnpj_cpf_do_socio: '***123456**' }],
};

describe('consulta do cartão CNPJ (ADR-0022)', () => {
  it('lê a resposta da BrasilAPI e descarta sócios, telefone e e-mail', () => {
    const card = cardFromBrasilApi(PAYLOAD);
    expect(card).toEqual({
      corporateName: 'CLINICA FICTICIA DE VACINAS LTDA',
      tradeName: 'VACINAS FICTICIAS',
      street: 'RUA DAS FLORES',
      number: '100',
      complement: 'SALA 2',
      district: 'CENTRO',
      postalCode: '57000000',
      city: 'MACEIO',
      uf: 'AL',
      mainCnae: { code: '8630506', description: 'Serviços de vacinação e imunização humana' },
      secondaryCnaes: [{ code: '4771701', description: 'Comércio varejista de produtos farmacêuticos' }],
      status: 'ATIVA',
      statusDate: '2020-01-02',
      openedOn: '2019-12-30',
      legalNature: 'Sociedade Empresária Limitada',
      size: 'MICRO EMPRESA',
    });
    const text = JSON.stringify(card);
    for (const pessoal of ['PESSOA FICTICIA', '8299999999', 'contato@exemplo.test'])
      expect(text).not.toContain(pessoal);
  });

  it('o CEP numérico recupera os zeros, o logradouro não repete o tipo e campos vazios viram nulos', () => {
    const card = cardFromBrasilApi({
      ...PAYLOAD,
      cep: 1001000,
      logradouro: 'RUA DAS FLORES',
      complemento: '',
      data_situacao_cadastral: '',
      cnaes_secundarios: null,
    });
    expect(card).toMatchObject({
      postalCode: '01001000',
      street: 'RUA DAS FLORES',
      complement: null,
      statusDate: null,
      secondaryCnaes: [],
    });
    expect(() => cardFromBrasilApi('não é JSON de CNPJ')).toThrow(CnpjLookupUnavailableError);
  });

  const response = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('BrasilAPI: só o CNPJ vai na URL; 404 é não encontrado; 429, 5xx e falha de rede são indisponíveis', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(response(200, PAYLOAD));
    const provider = new BrasilApiCnpjLookupProvider(fetchFn);
    expect((await provider.lookup('11222333000181')).uf).toBe('AL');
    expect(fetchFn.mock.calls[0]![0]).toBe('https://brasilapi.com.br/api/cnpj/v1/11222333000181');
    // Sem `user-agent`, o Cloudflare da BrasilAPI recusa o `fetch` do Node (403). O nome é genérico.
    expect(fetchFn.mock.calls[0]![1]?.headers).toEqual({ accept: 'application/json', 'user-agent': 'cnpj-lookup/1.0' });

    fetchFn.mockResolvedValueOnce(response(404));
    await expect(provider.lookup('11222333000181')).rejects.toBeInstanceOf(CnpjNotFoundError);
    fetchFn.mockResolvedValueOnce(response(429));
    await expect(provider.lookup('11222333000181')).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
    fetchFn.mockResolvedValueOnce(response(502));
    await expect(provider.lookup('11222333000181')).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
    fetchFn.mockRejectedValueOnce(new Error('timeout'));
    await expect(provider.lookup('11222333000181')).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
    // O CNPJ alfanumérico não sai da API.
    await expect(provider.lookup('12ABC34501DE35')).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
    expect(fetchFn).toHaveBeenCalledTimes(5);
  });

  it('simulado: 99… fora do ar, 00… não encontrado, o resto é um cartão fictício; desligado é indisponível', async () => {
    const simulated = new SimulatedCnpjLookupProvider();
    await expect(simulated.lookup('99000000000100')).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
    await expect(simulated.lookup('00000000000100')).rejects.toBeInstanceOf(CnpjNotFoundError);
    const card = await simulated.lookup('11222333000181');
    expect(card.corporateName).toContain('SIMULADA');
    expect(card.mainCnae?.code).toBe('8630506');
    await expect(new DisabledCnpjLookupProvider().lookup()).rejects.toBeInstanceOf(CnpjLookupUnavailableError);
  });
});
