import { Injectable } from '@nestjs/common';
import {
  SEX_BACKFILL_PER_REQUEST,
  type SexBackfillApplyRequest,
  type SexBackfillPreview,
  type SexBackfillResult,
} from '@sl/contracts';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import { canAccessUnit } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { sexFromFirstName } from './first-name-sex.js';
import { PatientStore } from './patient-store.js';

/** Cadastros por transação na gravação: cada lote trava as linhas dele. */
const BATCH = 50;

const CANDIDATE_SELECT = { id: true, fullName: true } as const;

/** O cadastro em branco e o sexo que o primeiro nome indica. */
interface PlannedFill {
  readonly patientId: string;
  readonly sex: 'female' | 'male';
}

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * Preencher o sexo que falta pelo primeiro nome (ADR-0069). A prévia só conta; a gravação confere de novo cada
 * cadastro, com a linha travada, e só grava se o sexo ainda estiver em branco. Nunca sobrescreve: quem já tem
 * `female`, `male` ou `not_informed` fica como está.
 */
@Injectable()
export class SexBackfillService {
  constructor(
    private readonly db: TenantDb,
    private readonly store: PatientStore,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async preview(auth: RequestAuth): Promise<SexBackfillPreview> {
    this.assertCanWritePatients(auth);
    return this.db.run(async (tx) => (await this.scan(tx)).preview);
  }

  async apply(auth: RequestAuth, client: ClientInfo, input: SexBackfillApplyRequest): Promise<SexBackfillResult> {
    this.assertCanWritePatients(auth);
    const before = await this.db.run((tx) => this.scan(tx));
    if (before.plan.length !== input.expectedFillable) throw new ProblemException('patient.sex_backfill_changed');
    let filled = 0;
    let skipped = 0;
    for (const batch of chunks(before.plan.slice(0, SEX_BACKFILL_PER_REQUEST), BATCH)) {
      const result = await this.db.run((tx) => this.fillBatch(tx, auth, client, batch));
      filled += result.filled;
      skipped += result.skipped;
    }
    const preview = await this.db.run(async (tx) => {
      const after = await this.scan(tx);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.sex_backfill_applied',
          entityType: 'patient',
          entityId: null,
          entityLabel: null,
          changes: {
            expectedFillable: input.expectedFillable,
            filled,
            skipped,
            remaining: after.preview.fillable,
          },
        },
        tx,
      );
      return after.preview;
    });
    return { filled, skipped, preview };
  }

  // ================================================================ procura

  /**
   * Todos os pacientes ativos sem sexo: as contagens da prévia e o que seria gravado (em ordem de id). Nenhum nome
   * sai daqui — só o id e o sexo deduzido.
   */
  private async scan(tx: TenantTransactionClient): Promise<{ preview: SexBackfillPreview; plan: PlannedFill[] }> {
    const rows = await tx.patient.findMany({
      where: { status: 'active', isPatient: true, sex: null },
      select: CANDIDATE_SELECT,
      orderBy: { id: 'asc' },
    });
    const preview: SexBackfillPreview = {
      withoutSex: rows.length,
      fillable: 0,
      female: 0,
      male: 0,
      ambiguousName: 0,
      checkedAt: this.clock.now().toISOString(),
    };
    const plan: PlannedFill[] = [];
    for (const row of rows) {
      const sex = sexFromFirstName(row.fullName);
      if (!sex) {
        preview.ambiguousName += 1;
        continue;
      }
      preview.fillable += 1;
      if (sex === 'female') preview.female += 1;
      else preview.male += 1;
      plan.push({ patientId: row.id, sex });
    }
    return { preview, plan };
  }

  // ================================================================ gravação

  /**
   * Um lote numa transação: trava as linhas (ordem fixa por id), confere cada cadastro de novo e grava só o que ainda
   * está sem sexo e cujo primeiro nome ainda dá o mesmo resultado. O que mudou desde a prévia é pulado.
   */
  private async fillBatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    batch: readonly PlannedFill[],
  ): Promise<{ filled: number; skipped: number }> {
    await this.store.lock(
      tx,
      batch.map((p) => p.patientId),
    );
    const rows = await tx.patient.findMany({
      where: { id: { in: batch.map((p) => p.patientId) }, status: 'active', isPatient: true, sex: null },
      select: CANDIDATE_SELECT,
    });
    const current = new Map(rows.map((r) => [r.id, r.fullName]));
    const now = this.clock.now();
    let filled = 0;
    for (const p of batch) {
      const fullName = current.get(p.patientId);
      if (fullName === undefined || sexFromFirstName(fullName) !== p.sex) continue;
      await tx.patient.update({
        where: { id: p.patientId },
        // O banco exige a versão subindo de 1 em 1: quem estava com a ficha aberta é avisado ao salvar.
        data: { sex: p.sex, version: { increment: 1 }, updatedAt: now, updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.updated',
          entityType: 'patient',
          entityId: p.patientId,
          entityLabel: null,
          // Só o nome do campo e a origem: o valor é dado pessoal e não entra na auditoria (como nas demais edições).
          changes: { fields: ['sex'], source: 'first_name' },
        },
        tx,
      );
      filled += 1;
    }
    return { filled, skipped: batch.length - filled };
  }

  // ================================================================ permissões

  /** Como a importação de pacientes (ADR-0033) e as mães (ADR-0040): `patients.write` na unidade ativa. */
  private assertCanWritePatients(auth: RequestAuth): void {
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    if (!unitId || !canAccessUnit(auth.units, unitId) || !hasAt(auth.grants, unitId, 'patients.write')) {
      throw new AccessDeniedProblem('access.forbidden', { details: { permission: 'patients.write', scope: 'unit' } });
    }
  }
}
