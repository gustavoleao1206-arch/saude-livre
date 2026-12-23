import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { CONTRACT_DOCUMENT_MAX_PAGES, type ContractDocumentProblem } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import {
  CONTRACT_READING_VERSION,
  type ContractReading,
  EMPTY_READING,
} from '../../core/documents/contract-reading.js';
import type { ContractPage, ContractWord } from '../../core/documents/contract-text.js';
import { DocumentOcr } from '../../core/documents/document-ocr.js';
import type { DocumentParser, DocumentParsing } from '../../core/documents/document-parser.js';
import type { PlacedImage } from '../../core/documents/pdf-layout.js';
import { describeError } from '../../core/errors/problem.filter.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Corrections } from './contract-import-review.js';

/** O leitor de contratos: outro limite de tempo e de memória, e sem disputar a vez com as contas a pagar. */
export const CONTRACT_PARSER = Symbol('CONTRACT_PARSER');

const INTERVAL_MS = 15_000;
/** Sem avançar por este tempo, o servidor caiu no meio da leitura. */
const STALE_MINUTES = 5;
const MAX_ATTEMPTS = 3;
/** Um contrato longo e todo escaneado leva alguns minutos; acima disso, a leitura desiste do resto. */
const DOCUMENT_MS = 20 * 60_000;
const IMAGE_MS = 90_000;
const PARSER_MS = 60_000;
/** Certeza média das palavras: abaixo disto, o que saiu não é o texto da página. */
const ILLEGIBLE = 45;

interface Claimed {
  readonly tenantId: string;
  readonly id: string;
  readonly importId: string;
  readonly attempts: number;
  readonly data: Uint8Array;
}
export interface DocumentOutcome {
  readonly status: 'read' | 'failed';
  readonly problem: ContractDocumentProblem | null;
  readonly pages: number;
  readonly pagesRead: number;
  readonly pagesFromImage: number;
  readonly reading: ContractReading;
}
const failed = (problem: ContractDocumentProblem, pages = 0): DocumentOutcome => ({
  status: 'failed',
  problem,
  pages,
  pagesRead: 0,
  pagesFromImage: 0,
  reading: EMPTY_READING,
});

/**
 * (ADR-0067) Lê os contratos em segundo plano, um documento por vez: o texto de cada página do PDF e, nas escaneadas, o
 * reconhecimento de imagem. A pessoa pode sair da tela e voltar. Nada do texto vai para o log. Desligada nos testes, que
 * chamam `runOnce`.
 */
@Injectable()
export class ContractImportQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('ContractImportQueue');
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  /** Chegou arquivo durante a rodada: dá mais uma volta no fim. */
  private again = false;
  private stopped = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly ocr: DocumentOcr,
    @Inject(CONTRACT_PARSER) private readonly parser: DocumentParser,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.wake(), INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Começa já, sem esperar o intervalo: chamada depois do envio do arquivo. */
  wake(): void {
    if (this.env.NODE_ENV === 'test' || this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    setImmediate(() => void this.runOnce().catch(() => undefined));
  }

  /** Lê o que estiver na fila. Devolve quantos documentos leu. */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let count = 0;
    try {
      do {
        this.again = false;
        for (const tenantId of await this.jobTenants.activeTenantIds()) {
          for (;;) {
            if (this.stopped) return count;
            const doc = await this.claim(tenantId);
            if (!doc) break;
            await this.process(doc);
            count += 1;
          }
        }
      } while (this.again);
      return count;
    } catch (error) {
      this.logger.error({ err: describeError(error) }, 'Falha ao ler um contrato da fila');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private claim(tenantId: string): Promise<Claimed | null> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return null;
      const now = this.clock.now();
      const stale = new Date(now.getTime() - STALE_MINUTES * 60_000);
      await tx.$executeRaw`
        UPDATE company_contract_documents SET status = 'queued', reading_at = NULL
         WHERE status = 'reading' AND reading_at < ${stale} AND attempts < ${MAX_ATTEMPTS}`;
      const lost = await tx.$queryRaw<{ importId: string }[]>`
        SELECT DISTINCT import_id AS "importId" FROM company_contract_documents
         WHERE status = 'reading' AND reading_at < ${stale} AND attempts >= ${MAX_ATTEMPTS} ORDER BY import_id`;
      for (const { importId } of lost) {
        await this.lockImport(tx, importId);
        await tx.$executeRaw`
          UPDATE company_contract_documents SET status = 'failed', problem = 'interrupted', reading_at = NULL
           WHERE import_id = ${importId}::uuid AND status = 'reading' AND reading_at < ${stale}
             AND attempts >= ${MAX_ATTEMPTS}`;
        await this.settle(tx, importId);
      }
      const [doc] = await tx.$queryRaw<Omit<Claimed, 'tenantId'>[]>`
        UPDATE company_contract_documents d SET status = 'reading', attempts = d.attempts + 1, reading_at = ${now},
               pages_read = 0, pages_from_image = 0, problem = NULL
         WHERE d.id = (
           SELECT c.id FROM company_contract_documents c
             JOIN company_contract_imports i ON i.tenant_id = c.tenant_id AND i.id = c.import_id
            WHERE c.status = 'queued' AND c.removed_at IS NULL AND i.status IN ('reading', 'review')
            ORDER BY c.created_at, c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED)
        RETURNING d.id, d.import_id AS "importId", d.attempts, d.data`;
      return doc ? { ...doc, tenantId } : null;
    });
  }

  private async process(doc: Claimed): Promise<void> {
    let outcome: DocumentOutcome;
    try {
      outcome = await this.read(doc.data, (pages, read, images) => this.progress(doc, pages, read, images));
    } catch (error) {
      if (error instanceof Abandoned) return;
      this.logger.error({ err: describeError(error) }, 'A leitura de um contrato falhou');
      outcome = failed('interrupted');
    }
    await this.db.runAs({ tenantId: doc.tenantId, userId: null }, async (tx) => {
      // Na mesma ordem das telas: a importação e, depois, o documento.
      await this.lockImport(tx, doc.importId);
      // O documento retirado da importação no meio da leitura não volta.
      const [own] = await tx.$queryRaw<{ reading: ContractReading | null }[]>`
        SELECT reading FROM company_contract_documents
         WHERE id = ${doc.id}::uuid AND status = 'reading' AND attempts = ${doc.attempts} FOR NO KEY UPDATE`;
      if (!own) return;
      outcome = better(own.reading, outcome);
      const imported = await tx.companyContractImport.findUniqueOrThrow({
        where: { id: doc.importId },
        select: { corrections: true },
      });
      const chosen = (imported.corrections as Corrections).documentKinds?.[doc.id];
      await tx.companyContractDocument.update({
        where: { id: doc.id },
        data: {
          status: outcome.status,
          problem: outcome.problem,
          pages: outcome.pages,
          pagesRead: outcome.pagesRead,
          pagesFromImage: outcome.pagesFromImage,
          reading: storable({
            ...outcome.reading,
            extent: { read: outcome.pagesRead, images: outcome.pagesFromImage },
          }),
          readingAt: null,
          // O tipo que a pessoa escolheu vale mais que o que a leitura achou.
          ...(!chosen && outcome.status === 'read' && outcome.reading.kind !== 'other'
            ? { kind: outcome.reading.kind }
            : {}),
        },
      });
      await this.audit.record(
        {
          tenantId: doc.tenantId,
          outcome: outcome.status === 'read' ? 'success' : 'failure',
          actorUserId: null,
          action: 'contract_import.read',
          entityType: 'contract_import',
          entityId: doc.importId,
          entityLabel: 'Importação de contrato em PDF',
          changes: {
            documentId: doc.id,
            status: outcome.status,
            problem: outcome.problem,
            pages: outcome.pages,
            pagesFromImage: outcome.pagesFromImage,
          },
        },
        tx,
      );
      await this.settle(tx, doc.importId);
    });
  }

  /** Com todos os documentos lidos, a importação passa para a revisão. O aditivo se anuncia no próprio texto. */
  private async settle(tx: TenantTransactionClient, importId: string): Promise<void> {
    await this.lockImport(tx, importId);
    const row = await tx.companyContractImport.findUniqueOrThrow({
      where: { id: importId },
      select: { status: true, kind: true, corrections: true },
    });
    if (row.status !== 'reading') return;
    const waiting = await tx.companyContractDocument.count({
      where: { importId, removedAt: null, status: { in: ['queued', 'reading'] } },
    });
    if (waiting > 0) return;
    const main = await tx.companyContractDocument.findFirst({
      where: { importId, main: true, removedAt: null },
      select: { kind: true },
    });
    const kind =
      (row.corrections as Corrections).kind ??
      (main?.kind === 'amendment' ? 'amendment' : (row.kind as 'contract' | 'amendment'));
    await tx.companyContractImport.update({
      where: { id: importId },
      data: { status: 'review', kind, version: { increment: 1 } },
    });
  }

  private async lockImport(tx: TenantTransactionClient, importId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM company_contract_imports WHERE id = ${importId}::uuid FOR NO KEY UPDATE`;
  }

  /** Mostra o andamento. O arquivo trocado, retirado ou descartado para de ser lido: a fila é de todos. */
  private async progress(doc: Claimed, pages: number, read: number, images: number): Promise<void> {
    const mine = await this.db.runAs(
      { tenantId: doc.tenantId, userId: null },
      (tx) => tx.$executeRaw`
        UPDATE company_contract_documents
           SET pages = ${pages}, pages_read = ${read}, pages_from_image = ${images}, reading_at = ${this.clock.now()}
         WHERE id = ${doc.id}::uuid AND status = 'reading' AND attempts = ${doc.attempts} AND removed_at IS NULL`,
    );
    if (mine === 0) throw new Abandoned();
  }

  /** O arquivo inteiro: o que deu para ler, com a contagem verdadeira das páginas. */
  private async read(
    data: Uint8Array,
    progress: (pages: number, read: number, images: number) => Promise<void>,
  ): Promise<DocumentOutcome> {
    const started = Date.now();
    const parsing = this.parser.open(started + DOCUMENT_MS + 2 * PARSER_MS);
    try {
      const opened = await parsing.contract(data, CONTRACT_DOCUMENT_MAX_PAGES);
      if (!opened) return failed('damaged');
      if (opened.problem) return failed(opened.problem === 'encrypted' ? 'password' : 'damaged');
      const pages = opened.pages.length;
      let read = opened.pages.filter((p) => p === 'text' || p === 'empty').length;
      let images = 0;
      let illegible = 0;
      let skipped = opened.pages.filter((p) => p === 'unread').length;
      let blocked: 'ocr_disabled' | 'ocr_unavailable' | null = null;
      await progress(pages, read, images);
      const extra: ContractPage[] = [];
      for (const [i, state] of opened.pages.entries()) {
        if (state !== 'image') continue;
        if (!this.ocr.enabled) blocked = 'ocr_disabled';
        if (blocked || Date.now() - started > DOCUMENT_MS) {
          skipped += 1;
          continue;
        }
        const page = await this.readImagePage(parsing, i + 1);
        if (page === 'ocr_unavailable') blocked = page;
        if (page === null || page === 'ocr_unavailable') skipped += 1;
        else if (page === 'illegible') illegible += 1;
        else {
          extra.push(page);
          read += 1;
          images += 1;
        }
        await progress(pages, read, images);
      }
      const found = opened.pages.includes('text') || extra.length > 0;
      if (!found) {
        const problem = blocked ?? (illegible > 0 ? 'illegible' : skipped > 0 ? 'ocr_unavailable' : 'without_text');
        return {
          ...failed(skipped > 0 && !blocked && !opened.pages.includes('image') ? 'without_text' : problem, pages),
        };
      }
      const reading = await parsing.contractFields(extra);
      if (!reading) return failed('interrupted', pages);
      const problem =
        blocked ??
        (illegible > 0 ? 'illegible' : skipped > 0 ? 'pages_not_read' : opened.more ? 'too_many_pages' : null);
      return { status: 'read', problem, pages, pagesRead: read, pagesFromImage: images, reading };
    } finally {
      parsing.close();
    }
  }

  /** A página escaneada em palavras, cada uma no lugar dela na folha. */
  private async readImagePage(
    parsing: DocumentParsing,
    number: number,
  ): Promise<ContractPage | 'illegible' | 'ocr_unavailable' | null> {
    const images = await parsing.contractImage(number, CONTRACT_DOCUMENT_MAX_PAGES);
    if (!images || images.length === 0) return null;
    const words: ContractWord[] = [];
    for (const image of images) {
      const result = await this.ocr.read(Buffer.from(image.data), Date.now() + IMAGE_MS, true);
      if (!result.ok) return result.reason === 'timeout' ? null : 'ocr_unavailable';
      // Uma imagem abaixo da outra continua a leitura de onde a anterior parou.
      const below = Math.max(0, ...words.map((w) => w.bottom));
      words.push(...result.page.words.map((w) => placed(w, image, below)));
    }
    if (words.length < 4) return 'illegible';
    const certainty = words.reduce((sum, w) => sum + w.confidence, 0) / words.length;
    return certainty < ILLEGIBLE ? 'illegible' : { number, words };
  }
}

function placed(
  word: ContractWord | (Omit<ContractWord, 'box'> & { box?: never }),
  image: PlacedImage,
  below: number,
): ContractWord {
  const { at, box } = { at: word.at, box: image.box };
  return {
    ...word,
    top: word.top + below,
    bottom: word.bottom + below,
    box:
      at && box
        ? {
            x: box.x + (at.x / image.width) * box.w,
            y: box.y + (at.y / image.height) * box.h,
            w: (at.w / image.width) * box.w,
            h: (at.h / image.height) * box.h,
          }
        : null,
  };
}

/** A importação não precisa mais deste documento. */
class Abandoned extends Error {}

/** A releitura que falhou, ou leu menos páginas, não apaga a leitura que já estava boa: só diz o que houve. */
function better(stored: ContractReading | null, outcome: DocumentOutcome): DocumentOutcome {
  const extent = stored?.version === CONTRACT_READING_VERSION ? stored.extent : undefined;
  if (!stored || !extent || extent.read <= outcome.pagesRead) return outcome;
  return {
    status: 'read',
    problem: outcome.problem ?? 'pages_not_read',
    pages: Math.max(outcome.pages, extent.read),
    pagesRead: extent.read,
    pagesFromImage: extent.images,
    reading: stored,
  };
}

/** O PostgreSQL não guarda o caractere nulo nem meio caractere, e uma fonte quebrada pode trazê-los. */
function storable(reading: ContractReading): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(reading), (_key, value: unknown) =>
    typeof value === 'string' ? value.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '') : value,
  ) as Prisma.InputJsonValue;
}
