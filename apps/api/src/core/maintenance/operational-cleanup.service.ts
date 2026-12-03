import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Intervalo do job de limpeza (1 hora). */
export const CLEANUP_INTERVAL_MS = 3_600_000;

export interface CleanupResult {
  idempotencyKeys: number;
  usageCounters: number;
  usageSubjects: number;
  /** ADR-0025: marcas de "visto" da central de avisos com mais de 90 dias. */
  seenNotifications: number;
  /** ADR-0027: exportações da rede vencidas (o arquivo cifrado some do banco). */
  tenantExports: number;
  /** ADR-0035: links da redefinição de senha com mais de 7 dias. */
  passwordResetTokens: number;
}

/**
 * Apaga as linhas operacionais vencidas em todos os tenants (M02 3.5): chaves de idempotência
 * vencidas (antes ficavam para sempre), contadores de uso com mais de 25 h e, desde o ADR-0035, os links da
 * redefinição de senha com mais de 7 dias (`cleanup_password_reset_tokens()`). Chama a função
 * `cleanup_expired_operational_rows()` (SECURITY DEFINER, dona sl_owner): o papel da aplicação não
 * vê outros tenants, e a função só alcança linhas já vencidas. Roda ao subir e a cada hora; nos
 * testes não agenda (use `runOnce`).
 */
@Injectable()
export class OperationalCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('OperationalCleanup');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    const tick = () => void this.runOnce().catch(() => undefined);
    this.timer = setInterval(tick, CLEANUP_INTERVAL_MS);
    this.timer.unref();
    tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<CleanupResult> {
    try {
      const [row] = await this.prisma.$queryRaw<
        { idempotency_keys: bigint; usage_counters: bigint; usage_subjects: bigint }[]
      >`SELECT * FROM cleanup_expired_operational_rows()`;
      const [seen] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT cleanup_seen_notifications() AS n`;
      const [exports] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT expire_tenant_exports() AS n`;
      const [resets] = await this.prisma.$queryRaw<{ n: bigint }[]>`SELECT cleanup_password_reset_tokens() AS n`;
      const result = {
        idempotencyKeys: Number(row?.idempotency_keys ?? 0),
        usageCounters: Number(row?.usage_counters ?? 0),
        usageSubjects: Number(row?.usage_subjects ?? 0),
        seenNotifications: Number(seen?.n ?? 0),
        tenantExports: Number(exports?.n ?? 0),
        passwordResetTokens: Number(resets?.n ?? 0),
      };
      if (Object.values(result).some((n) => n > 0)) {
        this.logger.log(result, 'Linhas operacionais vencidas apagadas');
      }
      return result;
    } catch (error) {
      // Banco indisponível: tenta de novo na próxima hora (a API continua de pé).
      this.logger.warn({ err: (error as Error).name }, 'Falha na limpeza das linhas operacionais');
      throw error;
    }
  }
}
