import { describe, expect, it, vi } from 'vitest';
import {
  addressFromAwesomeApi,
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

const AWESOME = {
  cep: '57035000',
  address_type: 'Rua',
  address_name: 'das Flores Fictícias',
  address: 'Rua das Flores Fictícias',
  state: 'AL',
  district: 'Bairro Fictício',
  lat: '-9.0',
  lng: '-35.0',
  city: 'Maceió',
  city_ibge: '2704302',
  ddd: '82',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Answer = () => Promise<Response>;
const BRASIL_URL = 'https://brasilapi.com.br/api/cep/v1/57035000';
const VIA_URL = 'https://viacep.com.br/ws/57035000/json/';
const AWESOME_URL = 'https://cep.awesomeapi.com.br/json/57035000';
const down: Answer = () => Promise.reject(new TypeError('fetch failed'));
const never: Answer = () => new Promise<Response>(() => undefined);
const answer =
  (status: number, body: unknown): Answer =>
  () =>
    Promise.resolve(json(status, body));
/** O `fetch` dos três provedores, respondido pelo começo da URL de cada um. */
function providers(answers: { brasil: Answer; via: Answer; awesome: Answer }) {
  return vi.fn<typeof fetch>((input) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith('https://brasilapi.com.br/')) return answers.brasil();
    if (url.startsWith('https://viacep.com.br/')) return answers.via();
    if (url.startsWith('https://cep.awesomeapi.com.br/')) return answers.awesome();
    throw new Error(`URL inesperada: ${url}`);
  });
}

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

  it('AwesomeAPI: o endereço completo no logradouro, sem coordenadas', () => {
    expect(addressFromAwesomeApi('57035000', { ...AWESOME, state: 'al' })).toEqual({
      postalCode: '57035000',
      street: 'Rua das Flores Fictícias',
      district: 'Bairro Fictício',
      city: 'Maceió',
      uf: 'AL',
      source: 'awesomeapi',
    });
    expect(() => addressFromAwesomeApi('57035000', { ...AWESOME, cep: '57035001' })).toThrow(CepLookupUnavailableError);
  });

  it('os três ao mesmo tempo: só o CEP na URL de cada provedor, nome genérico de cliente e prazo', async () => {
    const fetchFn = providers({ brasil: answer(200, BRASIL), via: answer(200, VIA), awesome: answer(200, AWESOME) });
    expect((await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000')).postalCode).toBe('57035000');
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([BRASIL_URL, VIA_URL, AWESOME_URL]);
    for (const [, init] of fetchFn.mock.calls) {
      expect(init?.headers).toEqual({ accept: 'application/json', 'user-agent': CEP_USER_AGENT });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('vale o primeiro endereço que chegar: o provedor que não responde não segura a consulta', async () => {
    const viaFirst = providers({ brasil: never, via: answer(200, VIA), awesome: never });
    expect((await new BrasilApiCepLookupProvider(viaFirst).lookup('57035000')).source).toBe('viacep');
    const awesomeFirst = providers({ brasil: never, via: never, awesome: answer(200, AWESOME) });
    expect((await new BrasilApiCepLookupProvider(awesomeFirst).lookup('57035000')).source).toBe('awesomeapi');
  });

  it('05/12: a BrasilAPI com 404 e o ViaCEP recusado, a AwesomeAPI traz o endereço', async () => {
    const fetchFn = providers({
      brasil: answer(404, { message: 'Todos os serviços de CEP retornaram erro.' }),
      via: down,
      awesome: answer(200, AWESOME),
    });
    expect(await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000')).toEqual({
      postalCode: '57035000',
      street: 'Rua das Flores Fictícias',
      district: 'Bairro Fictício',
      city: 'Maceió',
      uf: 'AL',
      source: 'awesomeapi',
    });
  });

  it('resposta estranha, de outro CEP ou erro de um provedor: vale o endereço do outro', async () => {
    for (const brasil of [
      down,
      answer(500, {}),
      answer(200, { cep: '11111111', state: 'SP', city: 'Outra' }),
      () => Promise.resolve(new Response('<html>', { status: 200 })),
    ]) {
      const fetchFn = providers({ brasil, via: answer(200, VIA), awesome: down });
      expect((await new BrasilApiCepLookupProvider(fetchFn).lookup('57035000')).source).toBe('viacep');
    }
  });

  it('o "não existe" explícito do ViaCEP ou da AwesomeAPI vira CEP não encontrado; o 404 da BrasilAPI, não', async () => {
    const notFound = { code: 'not_found', message: 'O CEP 57035000 nao foi encontrado' };
    for (const answers of [
      { brasil: answer(404, {}), via: answer(200, { erro: true }), awesome: down },
      { brasil: answer(404, {}), via: down, awesome: answer(404, notFound) },
      { brasil: answer(404, {}), via: answer(200, { erro: 'true' }), awesome: answer(404, notFound) },
    ]) {
      await expect(new BrasilApiCepLookupProvider(providers(answers)).lookup('57035000')).rejects.toBeInstanceOf(
        CepNotFoundError,
      );
    }
    // Um diz que não existe, outro traz o endereço: vale o endereço.
    const mixed = providers({
      brasil: answer(404, {}),
      via: answer(200, { erro: true }),
      awesome: answer(200, AWESOME),
    });
    expect((await new BrasilApiCepLookupProvider(mixed).lookup('57035000')).source).toBe('awesomeapi');
  });

  it('nenhum com resposta útil: indisponível (o 404 da BrasilAPI e o 404 sem `not_found` não são "não existe")', async () => {
    for (const answers of [
      { brasil: answer(404, {}), via: down, awesome: down },
      { brasil: answer(503, {}), via: answer(400, {}), awesome: answer(404, { message: 'outra coisa' }) },
      { brasil: down, via: down, awesome: () => Promise.resolve(new Response('<html>', { status: 404 })) },
    ]) {
      await expect(new BrasilApiCepLookupProvider(providers(answers)).lookup('57035000')).rejects.toBeInstanceOf(
        CepLookupUnavailableError,
      );
    }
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
