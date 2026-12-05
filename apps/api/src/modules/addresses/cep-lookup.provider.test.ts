import { describe, expect, it, vi } from 'vitest';
import {
  addressFromBrasilApi,
  addressFromViaCep,
  BrasilApiCepLookupProvider,
  CEP_USER_AGENT,
  CepLookupUnavailableError,
  CepNotFoundError,
  DisabledCepLookupProvider,
  SimulatedCepLookupProvider,
} from './cep-lookup.provider.js';

/** Respostas sintéticas nos formatos da BrasilAPI e do ViaCEP (endereço fictício). */
const BRASIL = {
  cep: '57035000',
  state: 'AL',
  city: 'Maceió',
  neighborhood: 'Bairro Fictício',
  street: 'Rua das Flores Fictícias',
  service: 'open-cep',
  location: { type: 'Point', coordinates: {} },
};
const VIA = {
  cep: '57035-000',
  logradouro: 'Rua das Flores Fictícias',
  complemento: 'até 999/1000',
  bairro: 'Bairro Fictício',
  localidade: 'Maceió',
  uf: 'AL',
  ibge: '2704302',
  ddd: '82',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('consulta do CEP (ADR-0039)', () => {
  it('BrasilAPI: só os campos do cadastro, sem o complemento de faixa nem a localização', () => {
    expect(addressFromBrasilApi('57035000', BRASIL)).toEqual({
      postalCode: '57035000',
      street: 'Rua das Flores Fictícias',
      district: 'Bairro Fictício',
      city: 'Maceió',
      uf: 'AL',
      source: 'brasilapi',
    });
  });

  it('ViaCEP: o CEP com hífen vale, a UF em minúsculas é corrigida e `erro: true` é o CEP que não existe', () => {
    expect(addressFromViaCep('57035000', { ...VIA, uf: 'al' })).toEqual({
      postalCode: '57035000',
      street: 'Rua das Flores Fictícias',
      district: 'Bairro Fictício',
      city: 'Maceió',
      uf: 'AL',
      source: 'viacep',
    });
    expect(() => addressFromViaCep('57035000', { erro: true })).toThrow(CepNotFoundError);
    expect(() => addressFromViaCep('57035000', { erro: 'true' })).toThrow(CepNotFoundError);
  });

  it('CEP geral da cidade: logradouro e bairro vazios viram nulos', () => {
    expect(
      addressFromBrasilApi('57000000', { cep: '57000000', state: 'AL', city: 'Maceió', street: '', neighborhood: ' ' }),
    ).toEqual({ postalCode: '57000000', street: null, district: null, city: 'Maceió', uf: 'AL', source: 'brasilapi' });
  });

  it('texto do provedor: sem caracteres de controle, espaços juntados e tamanho do campo do cadastro', () => {
    const address = addressFromBrasilApi('57035000', {
      ...BRASIL,
      street: `Rua\u0000 com\n\tquebra   ${'x'.repeat(300)}`,
      neighborhood: 'b'.repeat(200),
      city: 'c'.repeat(200),
    });
    expect(address.street).toMatch(/^Rua com quebra x+$/);
    expect(address.street!.length).toBeLessThanOrEqual(150);
    expect(address.district).toHaveLength(80);
    expect(address.city).toHaveLength(80);
  });

  it('resposta inesperada: outro CEP, UF que não existe sem cidade, formato errado', () => {
    expect(() => addressFromBrasilApi('57035000', { ...BRASIL, cep: '57035001' })).toThrow(CepLookupUnavailableError);
    expect(() => addressFromBrasilApi('57035000', { cep: '57035000', state: 'XX', city: null })).toThrow(
      CepLookupUnavailableError,
    );
    expect(() => addressFromBrasilApi('57035000', 'não é JSON de objeto')).toThrow(CepLookupUnavailableError);
    expect(() => addressFromViaCep('57035000', { ...VIA, cep: 12 })).toThrow(CepLookupUnavailableError);
    // A UF desconhecida some, mas a cidade sozinha ainda serve.
    expect(addressFromBrasilApi('57035000', { ...BRASIL, state: 'XX' }).uf).toBeNull();
  });

  it('BrasilAPI responde: uma chamada só, com o CEP na URL do provedor, nome genérico de cliente e prazo', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(json(200, BRASIL));
    const address = await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000');
    expect(address.source).toBe('brasilapi');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://brasilapi.com.br/api/cep/v1/57035000');
    expect(init?.headers).toEqual({ accept: 'application/json', 'user-agent': CEP_USER_AGENT });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('BrasilAPI sem o endereço (404, que ela usa até quando falha): o ViaCEP responde', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(404, { message: 'Todos os serviços de CEP retornaram erro.' }))
      .mockResolvedValueOnce(json(200, VIA));
    const address = await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000');
    expect(address.source).toBe('viacep');
    expect(fetchFn.mock.calls[1]![0]).toBe('https://viacep.com.br/ws/57035000/json/');
  });

  it('BrasilAPI fora do ar ou com resposta estranha: o ViaCEP responde', async () => {
    for (const first of [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(json(500, {})),
      () => Promise.resolve(json(200, { cep: '11111111', state: 'SP', city: 'Outra' })),
      () => Promise.resolve(new Response('<html>', { status: 200 })),
    ]) {
      const fetchFn = vi.fn<typeof fetch>().mockImplementationOnce(first).mockResolvedValueOnce(json(200, VIA));
      expect((await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000')).source).toBe('viacep');
    }
  });

  it('só o "não existe" explícito do ViaCEP vira CEP não encontrado; o resto é indisponível', async () => {
    const notFound = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(404, {}))
      .mockResolvedValueOnce(json(200, { erro: true }));
    await expect(new BrasilApiCepLookupProvider(notFound).lookup('57035999')).rejects.toBeInstanceOf(CepNotFoundError);

    const bothDown = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(404, {}))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(new BrasilApiCepLookupProvider(bothDown).lookup('57035999')).rejects.toBeInstanceOf(
      CepLookupUnavailableError,
    );

    const viaBadRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(503, {}))
      .mockResolvedValueOnce(json(400, {}));
    await expect(new BrasilApiCepLookupProvider(viaBadRequest).lookup('57035999')).rejects.toBeInstanceOf(
      CepLookupUnavailableError,
    );
  });

  it('simulada (fora de produção): Maceió fictícia, CEP geral, não encontrado e queda, sem rede', async () => {
    const sim = new SimulatedCepLookupProvider();
    expect(await sim.lookup('57035123')).toEqual({
      postalCode: '57035123',
      street: 'Rua Simulada 123',
      district: 'Bairro Simulado',
      city: 'Maceió',
      uf: 'AL',
      source: 'simulated',
    });
    expect(await sim.lookup('57035000')).toMatchObject({ street: null, district: null, city: 'Maceió', uf: 'AL' });
    await expect(sim.lookup('00123456')).rejects.toBeInstanceOf(CepNotFoundError);
    await expect(sim.lookup('99123456')).rejects.toBeInstanceOf(CepLookupUnavailableError);
  });

  it('desligada: avisa que não está ligada e recusa a consulta', async () => {
    const off = new DisabledCepLookupProvider();
    expect(off.enabled).toBe(false);
    await expect(off.lookup()).rejects.toBeInstanceOf(CepLookupUnavailableError);
  });
});
