import { Injectable } from '@nestjs/common';
import {
  TENANT_EXPORT_MAX_DOWNLOADS,
  TENANT_EXPORT_REQUEST_DAYS,
  type TenantExport,
  type TenantExportList,
  type TenantExportStatus,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { lockedTenantPhase, SEALING_DETAIL } from '../../core/tenancy/tenant-active.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { TenantExport as TenantExportModel } from '../../generated/prisma/client.js';

/**
 * A impressão digital (ADR-0034) é da plataforma: a API nunca a carrega, e o banco garante (o sl_app não tem SELECT na
 * coluna). Toda leitura omite a coluna, e as gravações devolvem só o id.
 */
type TenantExportRow = Omit<TenantExportModel, 'fingerprint'>;
const WITHOUT_FINGERPRINT = { fingerprint: true } as const;

const OPEN: readonly TenantExportStatus[] = ['requested', 'ready'];

/** O arquivo pronto para entregar: nome, tamanho e a quantidade de pedaços. */
export interface ReadyFile {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly chunks: number;
}

/**
 * Exportação completa da rede (M15a e M15c, ADR-0027) — `admin.data.export` de rede (sensível, MFA).
 *
 * A rede pede, cancela, baixa e confirma o recebimento; quem gera é a plataforma, no servidor (o sl_app não grava o
 * arquivo: só lê os pedaços e os apaga). Tudo fica na auditoria da rede. O arquivo some na confirmação, no
 * cancelamento ou no vencimento (limpeza operacional, `expire_tenant_exports`).
 */
@Injectable()
export class TenantExportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth): Promise<TenantExportList> {
    return this.db.run(async (tx) => {
      const rows = await tx.tenantExport.findMany({
        omit: WITHOUT_FINGERPRINT,
        where: { tenantId: auth.session.tenantId },
        orderBy: { requestedAt: 'desc' },
        take: 20,
      });
      return { items: await this.present(tx, rows) };
    });
  }

  async request(auth: RequestAuth, client: ClientInfo): Promise<TenantExport> {
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + TENANT_EXPORT_REQUEST_DAYS * 86_400_000);
    return this.db.run(async (tx) => {
      // Serializa os pedidos da rede (o índice único parcial é a trava final).
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
      await this.requireWritable(tx, tenantId);
      const open = await tx.tenantExport.count({ where: { tenantId, status: { in: [...OPEN] } } });
      if (open > 0) throw new ProblemException('tenant_export.already_open');
      const [created] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO tenant_exports (tenant_id, requested_by, requested_at, expires_at)
        VALUES (${tenantId}::uuid, ${auth.user.id}::uuid, ${now}, ${expiresAt})
        RETURNING id`;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'tenant_export.requested',
          entityType: 'tenant_export',
          entityId: created!.id,
          entityLabel: 'Exportação completa da rede',
          changes: { expiresAt: expiresAt.toISOString() },
        },
        tx,
      );
      return this.one(tx, created!.id);
    });
  }

  async cancel(auth: RequestAuth, client: ClientInfo, id: string): Promise<TenantExport> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      if (!OPEN.includes(row.status as TenantExportStatus)) throw new ProblemException('tenant_export.not_open');
      await tx.tenantExportChunk.deleteMany({ where: { exportId: id } });
      await tx.tenantExport.update({
        where: { id },
        data: { status: 'canceled', canceledAt: this.clock.now(), canceledBy: auth.user.id },
        // ADR-0034: o retorno é só o id (o sl_app não lê a impressão digital; o banco recusaria).
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'tenant_export.canceled',
          entityType: 'tenant_export',
          entityId: id,
          entityLabel: row.fileName ?? 'Exportação completa da rede',
          changes: { previousStatus: row.status },
        },
        tx,
      );
      return this.one(tx, id);
    });
  }

  /** Confirma o recebimento: o arquivo some do servidor. Só depois de baixar ao menos uma vez. */
  async confirm(auth: RequestAuth, client: ClientInfo, id: string): Promise<TenantExport> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      this.requireReady(row);
      if (row.downloads === 0) throw new ProblemException('tenant_export.not_downloaded');
      await tx.tenantExportChunk.deleteMany({ where: { exportId: id } });
      await tx.tenantExport.update({
        where: { id },
        data: { status: 'delivered', deliveredAt: this.clock.now(), deliveredBy: auth.user.id },
        // ADR-0034: o retorno é só o id (o sl_app não lê a impressão digital; o banco recusaria).
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'tenant_export.delivered',
          entityType: 'tenant_export',
          entityId: id,
          entityLabel: row.fileName,
          changes: { downloads: row.downloads },
        },
        tx,
      );
      return this.one(tx, id);
    });
  }

  /** Abre um download: confere a situação e o limite, conta e audita. Os pedaços vêm depois (`chunk`). */
  async startDownload(auth: RequestAuth, client: ClientInfo, id: string): Promise<ReadyFile> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id);
      this.requireReady(row);
      if (row.downloads >= TENANT_EXPORT_MAX_DOWNLOADS) {
        throw new ProblemException('tenant_export.download_limit_reached');
      }
      const download = row.downloads + 1;
      await tx.tenantExport.update({
        where: { id },
        data: { downloads: download, lastDownloadAt: this.clock.now() },
        // ADR-0034: o retorno é só o id (o sl_app não lê a impressão digital; o banco recusaria).
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'tenant_export.downloaded',
          entityType: 'tenant_export',
          entityId: id,
          entityLabel: row.fileName,
          changes: { download, maxDownloads: TENANT_EXPORT_MAX_DOWNLOADS },
        },
        tx,
      );
      return {
        id,
        name: row.fileName!,
        size: Number(row.fileSize),
        sha256: row.fileSha256!,
        chunks: row.chunkCount!,
      };
    });
  }

  /** Um pedaço do arquivo (nulo se a exportação foi cancelada ou confirmada no meio do download). */
  async chunk(exportId: string, seq: number): Promise<Uint8Array | null> {
    const row = await this.db.run((tx) =>
      tx.tenantExportChunk.findUnique({ where: { exportId_seq: { exportId, seq } }, select: { data: true } }),
    );
    return row?.data ?? null;
  }

  private requireReady(row: TenantExportRow): void {
    if (row.status !== 'ready') throw new ProblemException('tenant_export.not_ready');
    // Venceu e a limpeza ainda não passou: trata como vencida (a limpeza apaga na próxima hora).
    if (row.expiresAt.getTime() <= this.clock.now().getTime()) throw new ProblemException('tenant_export.not_open');
  }

  /**
   * (ADR-0034) A rede aceita a gravação: ativa ou em encerramento, com a linha dela travada (`FOR SHARE`) nesta
   * transação. A marca do lacre espera esta transação terminar, ou esta já a enxerga e recusa.
   */
  private async requireWritable(tx: TenantTransactionClient, tenantId: string): Promise<void> {
    const phase = await lockedTenantPhase(tx, tenantId);
    if (phase !== 'active' && phase !== 'closing')
      throw new ProblemException('access.forbidden', { detail: SEALING_DETAIL });
  }

  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<TenantExportRow> {
    await this.requireWritable(tx, auth.session.tenantId);
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM tenant_exports WHERE id = ${id}::uuid AND tenant_id = ${auth.session.tenantId}::uuid FOR UPDATE`;
    if (!locked) throw new ProblemException('resource.not_found');
    return tx.tenantExport.findUniqueOrThrow({ where: { id }, omit: WITHOUT_FINGERPRINT });
  }

  private async one(tx: TenantTransactionClient, id: string): Promise<TenantExport> {
    const row = await tx.tenantExport.findUniqueOrThrow({ where: { id }, omit: WITHOUT_FINGERPRINT });
    const [item] = await this.present(tx, [row]);
    return item!;
  }

  private async present(tx: TenantTransactionClient, rows: readonly TenantExportRow[]): Promise<TenantExport[]> {
    const ids = [...new Set(rows.flatMap((r) => [r.requestedBy, r.deliveredBy, r.canceledBy]).filter(Boolean))];
    const users = await tx.user.findMany({ where: { id: { in: ids as string[] } }, select: { id: true, name: true } });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const stamp = (at: Date | null, userId: string | null) =>
      at && userId ? { at: at.toISOString(), userId, name: nameOf.get(userId) ?? '' } : null;
    return rows.map((r) => ({
      id: r.id,
      status: r.status as TenantExportStatus,
      requested: stamp(r.requestedAt, r.requestedBy)!,
      expiresAt: r.expiresAt.toISOString(),
      readyAt: r.readyAt?.toISOString() ?? null,
      file:
        r.status === 'ready' && r.fileName
          ? {
              name: r.fileName,
              size: Number(r.fileSize),
              sha256: r.fileSha256!,
              tables: r.tableCount ?? 0,
              rows: Number(r.rowCount ?? 0),
            }
          : null,
      downloads: r.downloads,
      maxDownloads: TENANT_EXPORT_MAX_DOWNLOADS,
      lastDownloadAt: r.lastDownloadAt?.toISOString() ?? null,
      delivered: stamp(r.deliveredAt, r.deliveredBy),
      canceled: stamp(r.canceledAt, r.canceledBy),
      expiredAt: r.expiredAt?.toISOString() ?? null,
    }));
  }
}
