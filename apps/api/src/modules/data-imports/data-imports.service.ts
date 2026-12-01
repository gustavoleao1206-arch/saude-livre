import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  type BrTimezone,
  DATA_IMPORT_KIND_LABELS,
  DATA_IMPORT_MAX_ISSUES,
  DATA_IMPORT_OPEN_STATUSES,
  DATA_IMPORT_READY_MINUTES,
  DATA_IMPORT_SUMMARY_HOURS,
  type DataImport,
  type DataImportCounts,
  type DataImportFormat,
  type DataImportIssue,
  type DataImportKind,
  type DataImportList,
  type DataImportStatus,
  localDateTimeOf,
  SUPPLIER_IMPORT_ALREADY_REGISTERED,
  SUPPLIER_IMPORT_FIELD_WARNINGS,
  SUPPLIER_IMPORT_INVALID_REASONS,
  type SupplierImportCounts,
} from '@sl/contracts';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import { canAccessUnit, networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { SheetRow } from '../../core/import/xlsx.js';
import { TenantContext } from '../../core/tenancy/tenant-context.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { columnKey } from '../patients/legacy-import/csv.js';
import { type ImportCounts, runLegacyImport } from '../patients/legacy-import/importer.js';
import { mapLegacyRow } from '../patients/legacy-import/rows.js';
import { PatientStore } from '../patients/patient-store.js';
import { PatientsService } from '../patients/patients.service.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { SuppliersService } from '../suppliers/suppliers.service.js';
import { DATA_IMPORT_POLICY, type DataImportPolicy } from './data-import-policy.js';
import { assertPatientHeader, readSheet, sanitizeFileName } from './spreadsheet.js';
import { mapSupplierRow, type SupplierColumns, supplierColumns } from './supplier-rows.js';

/**
 * Importação de planilhas pela tela (ADR-0033). O arquivo e as linhas ficam SÓ na memória deste processo (a API roda
 * numa réplica só, `infra/production/README.md`): nada de dado pessoal em banco temporário, disco, log ou erro.
 *
 * 1. Envio: confere o formato e o cabeçalho na hora e cria a importação em `checking` (uma aberta por rede).
 * 2. Conferência em segundo plano: a mesma carga em simulação (`dryRun`), só com leituras; termina em `ready`, com a
 *    prévia e as linhas com problema (número e códigos), e vence em `DATA_IMPORT_READY_MINUTES`.
 * 3. "Cadastrar" (só quem enviou): `running`, linha a linha pelos serviços de sempre (pacientes pelo `PatientsService`,
 *    com o código de origem em `patient_legacy_refs`; fornecedores pelo `SuppliersService`, CNPJ já cadastrado é
 *    pulado), com a sessão de quem confirmou. Termina em `done`; uma falha inesperada para em `failed`, com só o TIPO
 *    do erro — o que já entrou fica, e rodar de novo pula o que já entrou.
 * Ao terminar (ou vencer, ou ser cancelada), as linhas saem da memória; o resumo fica `DATA_IMPORT_SUMMARY_HOURS`.
 */

interface Job {
  readonly id: string;
  /** Ordem de criação (desempata a lista quando o relógio não andou). */
  readonly seq: number;
  readonly tenantId: string;
  readonly kind: DataImportKind;
  readonly format: DataImportFormat;
  readonly fileName: string | null;
  readonly createdAt: Date;
  readonly createdBy: { readonly userId: string; readonly name: string };
  readonly unit: { readonly id: string; readonly name: string; readonly timezone: BrTimezone } | null;
  readonly rows: number;
  status: DataImportStatus;
  expiresAt: Date;
  /** A planilha (dados pessoais): só na memória e só até a importação terminar. */
  sheet: { readonly header: readonly string[]; readonly rows: readonly SheetRow[] } | null;
  readonly supplierColumns: SupplierColumns | null;
  progress: { processed: number; total: number };
  preview: DataImportCounts | null;
  result: DataImportCounts | null;
  issues: DataImportIssue[];
  issuesTotal: number;
  failureType: string | null;
  confirmed: { readonly at: Date; readonly userId: string; readonly name: string } | null;
  finishedAt: Date | null;
  /** A conferência cancelada para de consultar (a carga não para por isso: só no desligamento da API). */
  stop: boolean;
  /** (ADR-0026) A rede foi suspensa no meio: a conferência e a carga param antes da próxima linha. */
  suspended: boolean;
}

interface RunOutcome {
  readonly counts: DataImportCounts;
  readonly issues: DataImportIssue[];
}

/** A API desligou no meio da carga: o que já entrou fica, e a importação para como falha. */
class ShutdownError extends Error {
  override readonly name = 'ApiShutdownError';
}

/** A rede foi suspensa no meio da carga: o que já entrou fica, e a importação para como falha. */
class TenantSuspendedError extends Error {
  override readonly name = 'TenantSuspendedError';
}

/** Contagens até a falha (a carga para no meio e o que já entrou fica). */
class PartialRunError extends Error {
  override readonly name = 'PartialRunError';
  constructor(
    readonly original: unknown,
    readonly counts: DataImportCounts | null,
  ) {
    super('Falha no meio da importação');
  }
}

const OPEN = new Set<DataImportStatus>(DATA_IMPORT_OPEN_STATUSES);
const TERMINAL = new Set<DataImportStatus>(['done', 'failed', 'expired', 'canceled']);
const MINUTE = 60_000;
const SWEEP_INTERVAL_MS = MINUTE;

const zeroed = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

/** Só o tipo do erro (nome e código), nunca a mensagem: a do banco pode trazer valores das linhas. */
export function errorType(error: unknown): string {
  if (error instanceof ProblemException) return `problema ${error.code}`;
  if (!(error instanceof Error)) return 'Erro';
  const name = /^[\w.$-]{1,60}$/.test(error.name) ? error.name : 'Erro';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[\w.-]{1,40}$/.test(code) ? `${name} ${code}` : name;
}

const patientCounts = (counts: ImportCounts): DataImportCounts => ({
  kind: 'patients',
  ...structuredClone(counts),
});

@Injectable()
export class DataImportsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('DataImports');
  private readonly jobs = new Map<string, Job>();
  private readonly tasks = new Set<Promise<void>>();
  private seq = 0;
  /** A API está desligando: a conferência e a carga param na próxima linha. */
  private closing = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly jobTenants: JobTenantsService,
    private readonly context: TenantContext,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly patients: PatientsService,
    private readonly patientStore: PatientStore,
    private readonly suppliers: SuppliersService,
    @Inject(DATA_IMPORT_POLICY) private readonly policy: DataImportPolicy,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    // Nos testes, o prazo é conferido a cada chamada (com o relógio do teste).
    if (this.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.closing = true;
    // Espera o que está em segundo plano (com teto: a API não fica presa ao desligar).
    await Promise.race([
      Promise.allSettled([...this.tasks]),
      new Promise((resolve) => setTimeout(resolve, 10_000).unref()),
    ]);
  }

  // ================================================================ rotas

  create(
    auth: RequestAuth,
    client: ClientInfo,
    kind: DataImportKind,
    contentType: string | undefined,
    body: unknown,
    fileNameHeader: string | string[] | undefined,
  ): DataImport {
    this.sweep();
    let unit: Job['unit'] = null;
    if (kind === 'patients') {
      if (!this.policy.patientsAllowed) throw new ProblemException('data_import.real_data_not_ready');
      const unitId = auth.requestUnitId ?? auth.activeUnitId;
      const found = unitId ? auth.units.find((u) => u.id === unitId) : undefined;
      if (!found) throw new ProblemException('data_import.unit_required');
      this.assertCanCreatePatients(auth, found.id);
      unit = { id: found.id, name: found.name, timezone: found.timezone };
    } else {
      this.assertCanCreateSuppliers(auth);
    }
    const sheet = readSheet(body, contentType);
    let columns: SupplierColumns | null = null;
    if (kind === 'patients') assertPatientHeader(sheet.header);
    else columns = supplierColumns(sheet.header);
    if (sheet.rows.length === 0) throw new ProblemException('data_import.no_rows');
    const tenantId = auth.session.tenantId;
    if ([...this.jobs.values()].some((j) => j.tenantId === tenantId && OPEN.has(j.status))) {
      throw new ProblemException('data_import.already_open');
    }
    const now = this.clock.now();
    const job: Job = {
      id: randomUUID(),
      seq: ++this.seq,
      tenantId,
      kind,
      format: sheet.format,
      fileName: sanitizeFileName(fileNameHeader),
      createdAt: now,
      createdBy: { userId: auth.user.id, name: auth.user.name },
      unit,
      rows: sheet.rows.length,
      status: 'checking',
      expiresAt: new Date(now.getTime() + DATA_IMPORT_READY_MINUTES * MINUTE),
      sheet: { header: sheet.header, rows: sheet.rows },
      supplierColumns: columns,
      progress: { processed: 0, total: sheet.rows.length },
      preview: null,
      result: null,
      issues: [],
      issuesTotal: 0,
      failureType: null,
      confirmed: null,
      finishedAt: null,
      stop: false,
      suspended: false,
    };
    this.jobs.set(job.id, job);
    this.background(() => this.check(job, auth, client));
    return this.view(job, auth);
  }

  list(auth: RequestAuth): DataImportList {
    this.sweep();
    const items = [...this.jobs.values()]
      .filter((j) => j.tenantId === auth.session.tenantId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.seq - a.seq)
      .map((j) => this.view(j, auth));
    return { items };
  }

  get(auth: RequestAuth, id: string): DataImport {
    this.sweep();
    return this.view(this.find(auth, id), auth);
  }

  async confirm(auth: RequestAuth, client: ClientInfo, id: string): Promise<DataImport> {
    this.sweep();
    const job = this.find(auth, id);
    if (job.status !== 'ready') throw new ProblemException('data_import.not_ready');
    if (job.createdBy.userId !== auth.user.id) throw new ProblemException('data_import.not_owner');
    // A permissão de agora (o papel pode ter mudado desde o envio).
    if (job.kind === 'patients') {
      if (!this.policy.patientsAllowed) throw new ProblemException('data_import.real_data_not_ready');
      this.assertCanCreatePatients(auth, job.unit!.id);
    } else {
      this.assertCanCreateSuppliers(auth);
    }
    const runAuth = this.authFor(auth, job);
    // A troca de situação vem antes de qualquer espera: uma segunda confirmação ao mesmo tempo já recebe `not_ready`.
    job.status = 'running';
    try {
      await this.audit.record({
        ...actorOf(runAuth, client),
        action: 'data_import.started',
        entityType: 'data_import',
        entityId: job.id,
        entityLabel: DATA_IMPORT_KIND_LABELS[job.kind],
        changes: { kind: job.kind, format: job.format, rows: job.rows },
      });
    } catch (error) {
      job.status = 'ready';
      throw error;
    }
    job.confirmed = { at: this.clock.now(), userId: auth.user.id, name: auth.user.name };
    job.progress = { processed: 0, total: job.rows };
    this.background(() => this.load(job, runAuth, client));
    return this.view(job, auth);
  }

  async cancel(auth: RequestAuth, client: ClientInfo, id: string): Promise<DataImport> {
    this.sweep();
    const job = this.find(auth, id);
    const previousStatus = job.status;
    if (previousStatus !== 'checking' && previousStatus !== 'ready') {
      throw new ProblemException('data_import.not_cancelable');
    }
    // Antes de qualquer espera: descartar é o lado seguro (a conferência para e nada mais é cadastrado).
    job.stop = true;
    this.finish(job, 'canceled');
    await this.audit.record({
      ...actorOf(auth, client),
      action: 'data_import.canceled',
      entityType: 'data_import',
      entityId: job.id,
      entityLabel: DATA_IMPORT_KIND_LABELS[job.kind],
      changes: { kind: job.kind, previousStatus, rows: job.rows },
    });
    return this.view(job, auth);
  }

  // ================================================================ permissões

  private assertCanCreatePatients(auth: RequestAuth, unitId: string): void {
    if (!canAccessUnit(auth.units, unitId) || !hasAt(auth.grants, unitId, 'patients.write')) {
      throw new AccessDeniedProblem('access.forbidden', { details: { permission: 'patients.write', scope: 'unit' } });
    }
  }

  private assertCanCreateSuppliers(auth: RequestAuth): void {
    if (!networkPermissions(auth.grants).includes('suppliers.manage')) {
      throw new AccessDeniedProblem('access.forbidden', {
        details: { permission: 'suppliers.manage', scope: 'network' },
      });
    }
  }

  /** A sessão de quem age, na unidade dos pacientes (os cadastros ficam registrados nela). */
  private authFor(auth: RequestAuth, job: Job): RequestAuth {
    return job.unit ? { ...auth, requestUnitId: job.unit.id } : auth;
  }

  // ================================================================ estado

  private find(auth: RequestAuth, id: string): Job {
    const job = this.jobs.get(id);
    // A rede SEMPRE da sessão: a importação de outra rede responde como inexistente.
    if (!job || job.tenantId !== auth.session.tenantId) throw new ProblemException('resource.not_found');
    return job;
  }

  /** Vence a prévia fora do prazo e tira da memória o resumo antigo. */
  private sweep(): void {
    const now = this.clock.now().getTime();
    for (const job of this.jobs.values()) {
      if (job.status === 'ready' && now >= job.expiresAt.getTime()) this.finish(job, 'expired');
      if (
        TERMINAL.has(job.status) &&
        job.finishedAt &&
        now - job.finishedAt.getTime() >= DATA_IMPORT_SUMMARY_HOURS * 60 * MINUTE
      ) {
        this.jobs.delete(job.id);
      }
    }
  }

  /** Estado final: as linhas saem da memória. */
  private finish(job: Job, status: DataImportStatus): void {
    job.status = status;
    job.finishedAt = this.clock.now();
    job.sheet = null;
  }

  private background(work: () => Promise<void>): void {
    const task = new Promise<void>((resolve) => setImmediate(resolve)).then(work).catch((error: unknown) => {
      this.logger.error({ err: errorType(error) }, 'Falha inesperada na importação de planilha');
    });
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }

  private view(job: Job, auth: RequestAuth): DataImport {
    const open = job.status === 'checking' || job.status === 'ready';
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      format: job.format,
      fileName: job.fileName,
      rows: job.rows,
      unit: job.unit ? { id: job.unit.id, name: job.unit.name } : null,
      progress: { ...job.progress },
      createdAt: job.createdAt.toISOString(),
      createdBy: { ...job.createdBy },
      expiresAt: job.expiresAt.toISOString(),
      confirmed: job.confirmed
        ? { at: job.confirmed.at.toISOString(), userId: job.confirmed.userId, name: job.confirmed.name }
        : null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
      preview: job.preview,
      result: job.result,
      issues: job.issues.slice(0, DATA_IMPORT_MAX_ISSUES),
      issuesTotal: job.issuesTotal,
      failureType: job.failureType,
      can: { confirm: job.status === 'ready' && job.createdBy.userId === auth.user.id, cancel: open },
    };
  }

  // ================================================================ segundo plano

  /** A conferência: a carga em simulação, só com leituras. */
  private async check(job: Job, auth: RequestAuth, client: ClientInfo): Promise<void> {
    try {
      const outcome = await this.run(job, this.authFor(auth, job), client, true);
      // Cancelada no meio, ou a API desligando (a prévia ficaria pela metade).
      if (job.status !== 'checking' || this.closing) return;
      // A rede suspensa no meio: a prévia ficaria pela metade, e a importação não fica pronta.
      if (job.suspended) throw new PartialRunError(new TenantSuspendedError(), outcome.counts);
      job.preview = outcome.counts;
      job.issues = outcome.issues;
      job.issuesTotal = outcome.issues.length;
      job.status = 'ready';
      job.expiresAt = new Date(this.clock.now().getTime() + DATA_IMPORT_READY_MINUTES * MINUTE);
    } catch (error) {
      if (job.status !== 'checking') return;
      job.failureType = errorType(error instanceof PartialRunError ? error.original : error);
      this.finish(job, 'failed');
      this.logger.warn({ kind: job.kind, err: job.failureType }, 'Falha na conferência da planilha');
    }
  }

  /** A carga, com a sessão de quem confirmou. */
  private async load(job: Job, auth: RequestAuth, client: ClientInfo): Promise<void> {
    let outcome: RunOutcome;
    try {
      outcome = await this.run(job, auth, client, false);
      // Parou no desligamento ou na suspensão da rede antes do fim: não é "concluída".
      if (job.suspended && outcome.counts.total < job.rows)
        throw new PartialRunError(new TenantSuspendedError(), outcome.counts);
      if (this.closing && outcome.counts.total < job.rows)
        throw new PartialRunError(new ShutdownError(), outcome.counts);
    } catch (error) {
      const original = error instanceof PartialRunError ? error.original : error;
      if (error instanceof PartialRunError && error.counts) job.result = error.counts;
      job.failureType = errorType(original);
      this.logger.warn({ kind: job.kind, err: job.failureType }, 'Falha na carga da planilha');
      // A auditoria antes da situação final: quem vê "failed" já encontra o evento.
      try {
        await this.audit.record({
          ...actorOf(auth, client),
          outcome: 'failure',
          action: 'data_import.failed',
          entityType: 'data_import',
          entityId: job.id,
          entityLabel: DATA_IMPORT_KIND_LABELS[job.kind],
          changes: { kind: job.kind, rows: job.rows, processed: job.progress.processed, errorType: job.failureType },
        });
      } catch (auditError) {
        this.logger.error({ err: errorType(auditError) }, 'Falha ao auditar a falha da importação');
      }
      this.finish(job, 'failed');
      return;
    }
    job.result = outcome.counts;
    job.issues = outcome.issues;
    job.issuesTotal = outcome.issues.length;
    try {
      await this.audit.record({
        ...actorOf(auth, client),
        action: 'data_import.completed',
        entityType: 'data_import',
        entityId: job.id,
        entityLabel: DATA_IMPORT_KIND_LABELS[job.kind],
        changes: { rows: job.rows, ...auditCounts(outcome.counts) },
      });
    } catch (auditError) {
      this.logger.error({ err: errorType(auditError) }, 'Falha ao auditar o fim da importação');
    }
    this.finish(job, 'done');
  }

  /**
   * Para antes da próxima linha: no desligamento da API, na conferência cancelada e (ADR-0026) na rede suspensa no
   * meio. A sessão de quem confirmou caiu na suspensão, mas a carga roda em segundo plano com ela guardada: por isso a
   * rede é conferida a cada linha (uma leitura simples, sem trava).
   */
  private async shouldStop(job: Job, dryRun: boolean): Promise<boolean> {
    if (this.closing || (dryRun && job.stop) || job.suspended) return true;
    const active = await this.jobTenants.isActive(job.tenantId);
    if (!active) job.suspended = true;
    return !active;
  }

  private run(job: Job, auth: RequestAuth, client: ClientInfo, dryRun: boolean): Promise<RunOutcome> {
    return job.kind === 'patients'
      ? this.runPatients(job, auth, client, dryRun)
      : this.runSuppliers(job, auth, client, dryRun);
  }

  private async runPatients(job: Job, auth: RequestAuth, client: ClientInfo, dryRun: boolean): Promise<RunOutcome> {
    const sheet = job.sheet!;
    const unit = job.unit!;
    // O dia da unidade de agora (quem é menor muda com a data): a conversão é refeita na carga.
    const today = localDateTimeOf(this.clock.now(), unit.timezone).date;
    const keys = sheet.header.map(columnKey);
    const rows = sheet.rows.map((r) => mapLegacyRow(r.line, new Map(keys.map((k, j) => [k, r.cells[j] ?? ''])), today));
    let live = null as ImportCounts | null;
    try {
      const result = await runLegacyImport(
        { service: this.patients, store: this.patientStore, db: this.db, context: this.context },
        {
          auth,
          client,
          unitId: unit.id,
          rows,
          dryRun,
          onProgress: (processed, counts) => {
            live = counts;
            job.progress = { processed, total: rows.length };
          },
          shouldStop: () => this.shouldStop(job, dryRun),
        },
      );
      // Por linha: os motivos da revisão e os campos descartados, sem nenhum valor.
      const byLine = new Map<number, string[]>();
      for (const entry of result.review) byLine.set(entry.line, [...entry.reasons]);
      for (const row of rows) {
        if (row.warnings.length > 0) byLine.set(row.line, [...(byLine.get(row.line) ?? []), ...row.warnings]);
      }
      const issues = [...byLine].sort(([a], [b]) => a - b).map(([line, reasons]) => ({ line, reasons }));
      return { counts: patientCounts(result.counts), issues };
    } catch (error) {
      throw new PartialRunError(error, live ? patientCounts(live) : null);
    }
  }

  private async runSuppliers(job: Job, auth: RequestAuth, client: ClientInfo, dryRun: boolean): Promise<RunOutcome> {
    const sheet = job.sheet!;
    const columns = job.supplierColumns!;
    const counts: SupplierImportCounts = {
      kind: 'suppliers',
      total: 0,
      created: 0,
      alreadyRegistered: 0,
      invalid: 0,
      invalidReasons: zeroed(SUPPLIER_IMPORT_INVALID_REASONS),
      warnings: zeroed(SUPPLIER_IMPORT_FIELD_WARNINGS),
      errors: {},
    };
    const issues: DataImportIssue[] = [];
    const scope = { tenantId: auth.session.tenantId, userId: auth.user.id, unitId: null, requestId: client.requestId };
    try {
      await this.context.run(scope, async () => {
        const seen = new Set<string>();
        let processed = 0;
        for (const raw of sheet.rows) {
          if (await this.shouldStop(job, dryRun)) break;
          const row = mapSupplierRow(raw.line, raw.cells, columns);
          counts.total += 1;
          for (const w of row.warnings) counts.warnings[w] += 1;
          const note = (...reasons: string[]) => {
            const all = [...reasons, ...row.warnings];
            if (all.length > 0) issues.push({ line: row.line, reasons: all });
          };
          let invalid = row.invalid;
          if (!invalid && seen.has(row.cnpj!)) invalid = 'cnpj_repetido';
          if (invalid || !row.input) {
            const reason = invalid ?? 'cnpj_invalido';
            counts.invalid += 1;
            counts.invalidReasons[reason] += 1;
            note(reason);
          } else {
            seen.add(row.input.cnpj);
            const cnpj = row.input.cnpj;
            const existing = await this.db.run((tx) =>
              tx.supplier.findFirst({ where: { cnpj }, select: { id: true } }),
            );
            if (existing) {
              counts.alreadyRegistered += 1;
              note(SUPPLIER_IMPORT_ALREADY_REGISTERED);
            } else if (dryRun) {
              counts.created += 1;
              note();
            } else {
              try {
                await this.suppliers.create(auth, client, row.input);
                counts.created += 1;
                note();
              } catch (error) {
                if (!(error instanceof ProblemException)) throw error;
                if (error.code === 'supplier.cnpj_duplicate') {
                  // Cadastrado por outra pessoa no meio da carga: conta como já cadastrado.
                  counts.alreadyRegistered += 1;
                  note(SUPPLIER_IMPORT_ALREADY_REGISTERED);
                } else {
                  counts.errors[error.code] = (counts.errors[error.code] ?? 0) + 1;
                  note(`erro:${error.code}`);
                }
              }
            }
          }
          processed += 1;
          job.progress = { processed, total: sheet.rows.length };
        }
      });
    } catch (error) {
      throw new PartialRunError(error, structuredClone(counts));
    }
    return { counts, issues };
  }
}

/** As contagens da auditoria: só os totais (nada de valor, e nenhuma chave que o mascaramento esconda). */
function auditCounts(counts: DataImportCounts): Record<string, unknown> {
  const sum = (record: Readonly<Record<string, number>>) => Object.values(record).reduce((a, b) => a + b, 0);
  if (counts.kind === 'patients') {
    return {
      kind: 'patients',
      created: counts.created,
      minors: counts.createdMinors,
      pending: counts.createdCpfPending,
      linked: counts.linked,
      alreadyImported: counts.alreadyImported,
      conflicts: counts.cpfConflicts,
      excluded: sum(counts.excluded),
      review: sum(counts.review),
      warnings: sum(counts.warnings),
      errors: sum(counts.errors),
    };
  }
  return {
    kind: 'suppliers',
    created: counts.created,
    alreadyRegistered: counts.alreadyRegistered,
    invalid: counts.invalid,
    warnings: sum(counts.warnings),
    errors: sum(counts.errors),
  };
}
