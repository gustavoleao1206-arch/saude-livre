import { Inject, Injectable } from '@nestjs/common';
import { type CepAddress, CEP_LOOKUPS_PER_HOUR } from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import {
  CEP_LOOKUP_PROVIDER,
  type CepAddressData,
  type CepLookupProvider,
  CepLookupUnavailableError,
  CepNotFoundError,
} from './cep-lookup.provider.js';

const HOUR_MS = 3_600_000;
/** O endereço de um CEP muda pouco: guardado por 7 dias. */
const FOUND_TTL_MS = 7 * 24 * HOUR_MS;
/** O CEP que não existe é lembrado por 1 hora (um CEP novo dos Correios aparece logo). */
const NOT_FOUND_TTL_MS = HOUR_MS;
/** Teto de CEPs guardados; o mais antigo sai primeiro. */
const CACHE_MAX = 5_000;

type CacheEntry = { readonly address: CepAddressData | null; readonly until: number };

/**
 * `POST /addresses/cep-lookup` (ADR-0039): o endereço do CEP, para a tela preencher o cadastro. Nada é gravado nem
 * auditado (o endereço de um CEP é dado público, e o CEP sozinho não diz de quem é).
 *
 * - **Cache em memória:** o mesmo CEP não vai de novo ao provedor (7 dias o encontrado, 1 hora o inexistente). Vale
 *   para todas as redes, porque só guarda o endereço público do CEP, nunca quem consultou.
 * - **Limite por pessoa:** `CEP_LOOKUPS_PER_HOUR` consultas ao provedor por hora, contadas em memória (o limite
 *   protege o provedor gratuito, não é de segurança; reinicia junto com a API). O CEP vindo do cache não conta.
 */
@Injectable()
export class CepLookupService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly usage = new Map<string, number[]>();

  constructor(
    @Inject(CEP_LOOKUP_PROVIDER) private readonly provider: CepLookupProvider,
    private readonly clock: ClockService,
  ) {}

  async lookup(auth: RequestAuth, cep: string): Promise<CepAddress> {
    if (!this.provider.enabled) throw new ProblemException('address.cep_lookup_unavailable');
    const now = this.clock.now().getTime();
    const cached = this.cache.get(cep);
    if (cached && cached.until > now) return this.answer(cached.address);
    if (cached) this.cache.delete(cep);

    this.consume(auth.user.id, now);
    let address: CepAddressData | null;
    try {
      address = await this.provider.lookup(cep);
    } catch (error) {
      if (error instanceof CepNotFoundError) address = null;
      else if (error instanceof CepLookupUnavailableError) throw new ProblemException('address.cep_lookup_unavailable');
      else throw error;
    }
    this.remember(cep, address, now);
    return this.answer(address);
  }

  private answer(address: CepAddressData | null): CepAddress {
    if (!address) throw new ProblemException('address.cep_not_found');
    return { ...address, uf: address.uf as CepAddress['uf'] };
  }

  /** Conta a consulta ao provedor na janela de 1 hora da pessoa, ou recusa com o tempo de espera. */
  private consume(userId: string, now: number): void {
    const recent = (this.usage.get(userId) ?? []).filter((at) => at > now - HOUR_MS);
    if (recent.length >= CEP_LOOKUPS_PER_HOUR) {
      this.usage.set(userId, recent);
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0]! + HOUR_MS - now) / 1000));
      throw new ProblemException('address.cep_lookup_limit_reached', { retryAfterSeconds });
    }
    recent.push(now);
    this.usage.set(userId, recent);
    // Quem não consulta há mais de uma hora sai do mapa (a memória fica do tamanho de quem está usando).
    if (this.usage.size > 1_000) {
      for (const [id, times] of this.usage) if (times.every((at) => at <= now - HOUR_MS)) this.usage.delete(id);
    }
  }

  private remember(cep: string, address: CepAddressData | null, now: number): void {
    if (this.cache.size >= CACHE_MAX) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(cep, { address, until: now + (address ? FOUND_TTL_MS : NOT_FOUND_TTL_MS) });
  }
}
