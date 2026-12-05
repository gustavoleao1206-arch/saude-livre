import { CEP_LOOKUPS_PER_HOUR, type ProblemCode } from '@sl/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import {
  type CepAddressData,
  type CepLookupProvider,
  CepLookupUnavailableError,
  CepNotFoundError,
} from './cep-lookup.provider.js';
import { CepLookupService } from './cep-lookup.service.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const address = (cep: string): CepAddressData => ({
  postalCode: cep,
  street: `Rua Fictícia ${cep.slice(5)}`,
  district: 'Bairro Fictício',
  city: 'Maceió',
  uf: 'AL',
  source: 'brasilapi',
});

function setup(lookup: (cep: string) => Promise<CepAddressData> = (cep) => Promise.resolve(address(cep))) {
  let now = Date.UTC(2026, 11, 4, 12);
  const provider = { enabled: true, lookup: vi.fn(lookup) } satisfies CepLookupProvider;
  const clock = { now: () => new Date(now) } as unknown as ClockService;
  const service = new CepLookupService(provider, clock);
  const as = (userId: string) => ({ user: { id: userId } }) as unknown as RequestAuth;
  return { service, provider, as, advance: (ms: number) => (now += ms) };
}

async function problemOf(promise: Promise<unknown>): Promise<{ code: ProblemCode; retryAfterSeconds?: number }> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProblemException);
  const p = error as ProblemException;
  return { code: p.code, ...(p.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: p.retryAfterSeconds }) };
}

const cepN = (n: number) => `57${String(n).padStart(6, '0')}`;

describe('CepLookupService (ADR-0039)', () => {
  it('o mesmo CEP fica guardado por 7 dias, para qualquer pessoa, sem ir de novo ao provedor', async () => {
    const { service, provider, as, advance } = setup();
    expect(await service.lookup(as('a'), '57035123')).toEqual(address('57035123'));
    expect(await service.lookup(as('b'), '57035123')).toEqual(address('57035123'));
    advance(7 * DAY - 1);
    await service.lookup(as('a'), '57035123');
    expect(provider.lookup).toHaveBeenCalledTimes(1);
    advance(2);
    await service.lookup(as('a'), '57035123');
    expect(provider.lookup).toHaveBeenCalledTimes(2);
  });

  it('o CEP que não existe é lembrado por 1 hora', async () => {
    const { service, provider, as, advance } = setup(() => Promise.reject(new CepNotFoundError()));
    expect(await problemOf(service.lookup(as('a'), '00123456'))).toEqual({ code: 'address.cep_not_found' });
    expect(await problemOf(service.lookup(as('a'), '00123456'))).toEqual({ code: 'address.cep_not_found' });
    expect(provider.lookup).toHaveBeenCalledTimes(1);
    advance(HOUR + 1);
    await problemOf(service.lookup(as('a'), '00123456'));
    expect(provider.lookup).toHaveBeenCalledTimes(2);
  });

  it('provedor fora do ar: indisponível, e a próxima consulta tenta de novo (a falha não fica guardada)', async () => {
    const { service, provider, as } = setup(() => Promise.reject(new CepLookupUnavailableError('teste')));
    expect(await problemOf(service.lookup(as('a'), '57035123'))).toEqual({ code: 'address.cep_lookup_unavailable' });
    await problemOf(service.lookup(as('a'), '57035123'));
    expect(provider.lookup).toHaveBeenCalledTimes(2);
  });

  it('erro inesperado do provedor não vira resposta de CEP', async () => {
    const { service, as } = setup(() => Promise.reject(new Error('bug')));
    await expect(service.lookup(as('a'), '57035123')).rejects.toThrow('bug');
  });

  it('consulta desligada: indisponível, sem chamar o provedor', async () => {
    const lookup = vi.fn();
    const provider = { enabled: false, lookup } as unknown as CepLookupProvider;
    const service = new CepLookupService(provider, { now: () => new Date() } as unknown as ClockService);
    expect(await problemOf(service.lookup({ user: { id: 'a' } } as unknown as RequestAuth, '57035123'))).toEqual({
      code: 'address.cep_lookup_unavailable',
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it(`limite de ${String(CEP_LOOKUPS_PER_HOUR)} consultas ao provedor por pessoa por hora; o CEP guardado continua respondendo`, async () => {
    const { service, provider, as, advance } = setup();
    for (let i = 0; i < CEP_LOOKUPS_PER_HOUR; i += 1) {
      await service.lookup(as('a'), cepN(i));
      advance(1_000);
    }
    const refused = await problemOf(service.lookup(as('a'), cepN(9_999)));
    expect(refused.code).toBe('address.cep_lookup_limit_reached');
    // A primeira consulta da janela foi há 120 s: faltam 3.480 s para ela sair da hora.
    expect(refused.retryAfterSeconds).toBe(HOUR / 1000 - CEP_LOOKUPS_PER_HOUR);
    expect(provider.lookup).toHaveBeenCalledTimes(CEP_LOOKUPS_PER_HOUR);

    // O CEP já guardado não conta; outra pessoa não é afetada.
    expect(await service.lookup(as('a'), cepN(0))).toEqual(address(cepN(0)));
    expect(await service.lookup(as('b'), cepN(9_999))).toEqual(address(cepN(9_999)));

    // Quando a primeira consulta sai da janela de 1 hora, abre uma vaga.
    advance(HOUR - CEP_LOOKUPS_PER_HOUR * 1_000);
    expect(await service.lookup(as('a'), cepN(8_888))).toEqual(address(cepN(8_888)));
    expect((await problemOf(service.lookup(as('a'), cepN(7_777)))).code).toBe('address.cep_lookup_limit_reached');
  });

  it('a recusa por limite não consome a vaga nem chama o provedor', async () => {
    const { service, provider, as, advance } = setup();
    for (let i = 0; i < CEP_LOOKUPS_PER_HOUR; i += 1) await service.lookup(as('a'), cepN(i));
    for (let i = 0; i < 5; i += 1) await problemOf(service.lookup(as('a'), cepN(5_000 + i)));
    expect(provider.lookup).toHaveBeenCalledTimes(CEP_LOOKUPS_PER_HOUR);
    advance(HOUR + 1);
    expect(await service.lookup(as('a'), cepN(5_000))).toEqual(address(cepN(5_000)));
  });
});
