import { TENANT_EXPORT_DOWNLOAD_HOURS } from '@sl/contracts';
import { maskChanges } from '../../../core/audit/masking.js';
import { runInTenantTransaction } from '../../../core/tenancy/tenant-transaction.js';
import { Prisma, type PrismaClient } from '../../../generated/prisma/client.js';
import { liveTenantBySlug, PlatformRefusedError, recordPlatformEvent, requireOperator } from '../platform-ops.js';
import {
  CLOSING_SETTLE_MINUTES,
  describeInFlight,
  hasInFlight,
  IN_FLIGHT_MINUTES,
  inFlightWork,
} from '../tenant-close.js';
import { buildTenantExport } from './build-export.js';
import { openersFrom } from './export-catalog.js';
import { takeFingerprint } from './fingerprint.js';
import { generateExportPassword } from './zip-aes.js';

/**
 * `platform tenant-export` (ADR-0027): a ÚNICA operação da plataforma que lê dados de negócio de uma rede, e só com o
 * pedido aberto pelo administrador dela no sistema. Gera o ZIP cifrado no banco, marca o pedido como pronto, registra
 * na auditoria da rede e na da plataforma (só números) e devolve a senha, que o comando mostra uma única vez.
 *
 * (ADR-0034) Na rede em encerramento, é a exportação FINAL: só 5 minutos depois do começo do encerramento (as gravações
 * da API em curso terminam) e sem envio externo em andamento (o resultado ainda seria gravado); no mesmo retrato do
 * arquivo, a impressão digital que o lacre confere.
 */

/** Tempo máximo da transação da exportação (o retrato do banco fica aberto até o fim). */
const EXPORT_TIMEOUT_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ExportTenantInput {
  readonly slug: string;
  readonly requestId: string;
  readonly operator: string;
}

export interface ExportTenantResult {
  readonly tenantId: string;
  readonly exportId: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly tables: number;
  readonly rows: number;
  readonly expiresAt: Date;
  /** (ADR-0034) A exportação final da rede em encerramento, com a impressão digital que o lacre confere. */
  readonly final: boolean;
  /** Mostrada uma única vez pelo comando; não fica gravada em lugar nenhum. */
  readonly password: string;
}

const stamp = (at: Date): string => at.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

export async function exportTenant(
  owner: PrismaClient,
  input: ExportTenantInput,
  env: { DATA_ENCRYPTION_KEY: string },
  now: Date = new Date(),
): Promise<ExportTenantResult> {
  const operator = requireOperator(input.operator);
  const requestId = input.requestId.trim().toLowerCase();
  if (!UUID.test(requestId))
    throw new PlatformRefusedError('Informe o pedido (--request, o código mostrado em "tenants").');
  const tenant = await liveTenantBySlug(owner, input.slug, { allowClosing: true });
  if (tenant.status !== 'active') {
    throw new PlatformRefusedError(
      `A rede "${input.slug}" está suspensa: o administrador não entraria para baixar. Para entregar a uma rede ` +
        'suspensa que vai encerrar, comece o encerramento (tenant-close --start): o login volta só para baixar e ' +
        'confirmar. Nada foi gerado.',
    );
  }
  const closing = tenant.closing_started_at;
  if (tenant.sealing_started_at) {
    throw new PlatformRefusedError(
      `O lacre da rede "${input.slug}" está em curso (ou foi interrompido): rode tenant-close de novo, ou cancele o ` +
        'encerramento (tenant-reactivate). Nada foi gerado.',
    );
  }
  if (closing && now.getTime() < closing.getTime() + CLOSING_SETTLE_MINUTES * 60_000) {
    const from = new Date(closing.getTime() + CLOSING_SETTLE_MINUTES * 60_000);
    throw new PlatformRefusedError(
      `A rede "${input.slug}" entrou em encerramento há menos de ${CLOSING_SETTLE_MINUTES} minutos: as gravações em ` +
        `curso terminam antes do retrato. Rode de novo a partir de ${from.toLocaleString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
        })} (Brasília). Nada foi gerado.`,
    );
  }
  const openers = openersFrom(env);
  const password = generateExportPassword();
  const expiresAt = new Date(now.getTime() + TENANT_EXPORT_DOWNLOAD_HOURS * 3_600_000);
  const fileName = `exportacao-${input.slug}-${stamp(now)}.zip`;

  const result = await runInTenantTransaction(
    owner,
    { tenantId: tenant.id },
    async (tx) => {
      // Filtro explícito pela rede: o papel dono tem políticas próprias (consulta do login) que alcançam todas.
      const [request] = await tx.$queryRaw<
        { id: string; status: string; requested_at: Date; requested_by: string; name: string }[]
      >`
        SELECT e.id, e.status, e.requested_at, e.requested_by, u.name
        FROM tenant_exports e
        JOIN users u ON u.tenant_id = e.tenant_id AND u.id = e.requested_by
        WHERE e.tenant_id = ${tenant.id}::uuid AND e.id = ${requestId}::uuid
        FOR UPDATE OF e`;
      if (!request) {
        throw new PlatformRefusedError(`A rede "${input.slug}" não tem o pedido ${requestId}. Nada foi gerado.`);
      }
      if (request.status !== 'requested') {
        throw new PlatformRefusedError(
          `O pedido ${requestId} não está esperando a geração (situação: ${request.status}). Nada foi gerado.`,
        );
      }
      if (closing) {
        // ADR-0034: o resultado de um envio em andamento seria gravado depois do retrato (e o lacre recusaria).
        const busy = await inFlightWork(tx, tenant.id, now);
        if (hasInFlight(busy)) {
          throw new PlatformRefusedError(
            `Há envio externo em andamento em "${input.slug}" (${describeInFlight(busy)}): o resultado ainda vai ser ` +
              `gravado. Rode de novo em ${IN_FLIGHT_MINUTES} minutos. Nada foi gerado.`,
          );
        }
      }
      const built = await buildTenantExport(tx, {
        tenant: { id: tenant.id, name: tenant.name, slug: input.slug },
        exportId: request.id,
        requested: { at: request.requested_at, by: { id: request.requested_by, name: request.name } },
        password,
        openers,
        now,
      });
      await tx.$executeRaw`
        UPDATE tenant_exports SET
          status = 'ready', ready_at = ${now}, expires_at = ${expiresAt}, file_name = ${fileName},
          file_size = ${built.bytes}, file_sha256 = ${built.sha256}, chunk_count = ${built.chunks},
          table_count = ${built.tables.length}, row_count = ${built.rows}
        WHERE id = ${request.id}::uuid AND tenant_id = ${tenant.id}::uuid`;
      // A rede vê na auditoria dela quando a plataforma gerou a exportação (sem pessoa: foi a plataforma).
      const changes = maskChanges('tenant_export.generated', {
        fileSize: built.bytes,
        tables: built.tables.length,
        rows: built.rows,
        sha256: built.sha256,
        expiresAt: expiresAt.toISOString(),
      });
      await tx.auditEvent.create({
        data: {
          tenantId: tenant.id,
          occurredAt: now,
          action: 'tenant_export.generated',
          outcome: 'success',
          entityType: 'tenant_export',
          entityId: request.id,
          entityLabel: fileName,
          ...(changes === null ? {} : { changes: changes as Prisma.InputJsonObject }),
        },
      });
      // ADR-0034: na exportação final, no mesmo retrato do arquivo (e depois do registro acima), o resumo de cada
      // tabela, para o lacre conferir que nada mudou depois.
      if (closing) {
        const fingerprint = await takeFingerprint(tx, tenant.id);
        await tx.$executeRaw`
          UPDATE tenant_exports SET fingerprint = ${JSON.stringify(fingerprint)}::jsonb
          WHERE id = ${request.id}::uuid AND tenant_id = ${tenant.id}::uuid`;
      }
      return built;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: EXPORT_TIMEOUT_MS, maxWait: 10_000 },
  );

  await recordPlatformEvent(owner, operator, 'tenant.exported', tenant.id, {
    slug: input.slug,
    exportId: requestId,
    closing: closing !== null,
    fileSize: result.bytes,
    sha256: result.sha256,
    tables: result.tables.length,
    rows: result.rows,
    expiresAt: expiresAt.toISOString(),
  });
  return {
    tenantId: tenant.id,
    exportId: requestId,
    fileName,
    bytes: result.bytes,
    sha256: result.sha256,
    tables: result.tables.length,
    rows: result.rows,
    expiresAt,
    final: closing !== null,
    password,
  };
}
