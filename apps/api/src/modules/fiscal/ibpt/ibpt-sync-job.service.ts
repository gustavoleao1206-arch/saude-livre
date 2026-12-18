import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../../../core/config/config.module.js';
import type { Env } from '../../../core/config/env.js';
import { JobTenantsService } from '../../../core/maintenance/job-tenants.service.js';
import { FiscalIbptService } from './fiscal-ibpt.service.js';

/** A cada hora, só os CNPJs na hora de consultar (uma vez por dia com a tabela em dia). */
export const IBPT_INTERVAL_MS = 3_600_000;
/** Primeira passada 10 minutos depois de subir (não disputa a partida). */
export const IBPT_FIRST_RUN_MS = 10 * 60_000;

export interface IbptRunResult {
  checked: number;
  updated: number;
  failed: number;
}

/**
 * Atualização periódica da tabela do IBPT (ADR-0049 etapa 2), um CNPJ de cada vez. A falha de um não para os outros, e o
 * log leva só a contagem: nunca o CNPJ, o token ou a resposta. Nos testes não agenda (use `runOnce`).
 */
@Injectable()
export class IbptSyncJobService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('IbptSync');
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly ibpt: FiscalIbptService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV' | 'IBPT_PROVIDER'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.IBPT_PROVIDER === 'disabled') return;
    const tick = () => void this.runOnce().catch(() => undefined);
    this.first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, IBPT_INTERVAL_MS);
      this.timer.unref();
    }, IBPT_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<IbptRunResult> {
    const total: IbptRunResult = { checked: 0, updated: 0, failed: 0 };
    if (this.running) return total;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        for (const legalEntityId of await this.ibpt.due(tenantId)) {
          try {
            const result = await this.ibpt.refresh(tenantId, legalEntityId);
            if (result === null) continue;
            total.checked += 1;
            if (result === 'updated') total.updated += 1;
            else if (result !== 'unchanged') total.failed += 1;
          } catch (error) {
            total.failed += 1;
            this.logger.error({ err: (error as Error).name }, 'Falha ao atualizar a tabela do IBPT de um CNPJ');
          }
        }
      }
      if (total.checked > 0 || total.failed > 0) this.logger.log({ ...total }, 'Tabela do IBPT conferida');
      return total;
    } finally {
      this.running = false;
    }
  }
}
