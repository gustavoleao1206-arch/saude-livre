import { Injectable } from '@nestjs/common';
import {
  type GuardianRelationship,
  MOTHER_LINKS_PER_REQUEST,
  type MotherLinkApplyRequest,
  type MotherLinkPreview,
  type MotherLinkResult,
  type MotherMatchOutcome,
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
import { ageFacts, dateColumn, isLegalEffective, isoDateOf, motherMatch } from './patient-rules.js';
import { PatientStore } from './patient-store.js';

/** Menores por transação na gravação: cada lote trava os menores e as mães dele. */
const BATCH = 50;
/** Ids por consulta `IN (...)`. */
const CHUNK = 2000;

const CHILD_SELECT = { id: true, status: true, birthDate: true, motherKey: true, motherUndeclared: true } as const;

interface ChildRow {
  readonly id: string;
  readonly status: string;
  readonly birthDate: Date | null;
  readonly motherKey: string | null;
  readonly motherUndeclared: boolean;
}

/** Situação de cada menor ativo: com responsável legal (fora da conta), sem o nome da mãe ou o resultado da procura. */
type Verdict =
  | { readonly kind: 'has_legal' }
  | { readonly kind: 'without_mother_name' }
  | { readonly kind: 'match'; readonly outcome: MotherMatchOutcome; readonly motherId: string | null };

/** Vínculo ativo em que um dos menores é o dependente ou o responsável. */
interface ActiveLink {
  readonly patientId: string;
  readonly guardianId: string;
  readonly relationship: string;
  readonly isLegal: boolean;
  readonly guardianActive: boolean;
}

interface PlannedLink {
  readonly childId: string;
  readonly motherId: string;
}

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * Ligar as mães já cadastradas como responsáveis legais dos menores sem responsável (ADR-0040). A prévia só conta; a
 * gravação confere de novo cada menor, com ele e a mãe travados, e liga como mãe, responsável legal e financeira.
 */
@Injectable()
export class MotherLinksService {
  constructor(
    private readonly db: TenantDb,
    private readonly store: PatientStore,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async preview(auth: RequestAuth): Promise<MotherLinkPreview> {
    this.assertCanWritePatients(auth);
    const today = this.store.today(auth);
    return this.db.run(async (tx) => (await this.scan(tx, today)).preview);
  }

  async apply(auth: RequestAuth, client: ClientInfo, input: MotherLinkApplyRequest): Promise<MotherLinkResult> {
    this.assertCanWritePatients(auth);
    const today = this.store.today(auth);
    const before = await this.db.run((tx) => this.scan(tx, today));
    if (before.plan.length !== input.expectedLinkable) throw new ProblemException('patient.mother_links_changed');
    let linked = 0;
    let skipped = 0;
    for (const batch of chunks(before.plan.slice(0, MOTHER_LINKS_PER_REQUEST), BATCH)) {
      const result = await this.db.run((tx) => this.linkBatch(tx, auth, client, batch, today));
      linked += result.linked;
      skipped += result.skipped;
    }
    const preview = await this.db.run(async (tx) => {
      const after = await this.scan(tx, today);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.mother_links_applied',
          entityType: 'patient',
          entityId: null,
          entityLabel: null,
          changes: { expectedLinkable: input.expectedLinkable, linked, skipped, remaining: after.preview.linkable },
        },
        tx,
      );
      return after.preview;
    });
    return { linked, skipped, preview };
  }

  // ================================================================ procura

  /** Todos os menores ativos da rede: as contagens da prévia e os vínculos a criar (em ordem de id). */
  private async scan(
    tx: TenantTransactionClient,
    today: string,
  ): Promise<{ preview: MotherLinkPreview; plan: PlannedLink[] }> {
    // Corte largo (1º de janeiro de 19 anos atrás); a idade exata sai de `ageFacts`.
    const since = dateColumn(`${Number(today.slice(0, 4)) - 19}-01-01`);
    const rows = await tx.patient.findMany({
      where: { status: 'active', birthDate: { gte: since } },
      select: CHILD_SELECT,
      orderBy: { id: 'asc' },
    });
    const verdicts = await this.judge(tx, rows, today);
    const preview: MotherLinkPreview = {
      minorsWithoutLegalGuardian: 0,
      withoutMotherName: 0,
      linkable: 0,
      motherNotFound: 0,
      ambiguous: 0,
      motherMissingBirthDate: 0,
      notEligible: 0,
      checkedAt: this.clock.now().toISOString(),
    };
    const plan: PlannedLink[] = [];
    for (const [childId, verdict] of verdicts) {
      if (verdict.kind === 'has_legal') continue;
      preview.minorsWithoutLegalGuardian += 1;
      if (verdict.kind === 'without_mother_name') {
        preview.withoutMotherName += 1;
        continue;
      }
      switch (verdict.outcome) {
        case 'linkable':
          preview.linkable += 1;
          plan.push({ childId, motherId: verdict.motherId! });
          break;
        case 'mother_not_found':
          preview.motherNotFound += 1;
          break;
        case 'ambiguous':
          preview.ambiguous += 1;
          break;
        case 'mother_missing_birth_date':
          preview.motherMissingBirthDate += 1;
          break;
        case 'not_eligible':
          preview.notEligible += 1;
          break;
      }
    }
    return { preview, plan };
  }

  /**
   * A situação de cada menor ativo entre `rows` (os demais ficam de fora): os vínculos ativos dele (como dependente e
   * como responsável) e os cadastros com o nome da mãe, pela regra única de `motherMatch`.
   */
  private async judge(
    tx: TenantTransactionClient,
    rows: readonly ChildRow[],
    today: string,
  ): Promise<Map<string, Verdict>> {
    const minors = rows.flatMap((r) => {
      const birthDate = isoDateOf(r.birthDate);
      return r.status === 'active' && birthDate && ageFacts(birthDate, today).isMinor ? [{ ...r, birthDate }] : [];
    });
    const links = new Map<string, ActiveLink>();
    for (const ids of chunks(
      minors.map((m) => m.id),
      CHUNK,
    )) {
      const found = await tx.patientGuardian.findMany({
        where: { endedAt: null, OR: [{ patientId: { in: ids } }, { guardianId: { in: ids } }] },
        select: {
          id: true,
          patientId: true,
          guardianId: true,
          relationship: true,
          isLegal: true,
          guardian: { select: { status: true } },
        },
      });
      for (const l of found) {
        links.set(l.id, {
          patientId: l.patientId,
          guardianId: l.guardianId,
          relationship: l.relationship,
          isLegal: l.isLegal,
          guardianActive: l.guardian.status === 'active',
        });
      }
    }
    const guardiansOf = new Map<string, ActiveLink[]>();
    const dependentsOf = new Map<string, string[]>();
    for (const l of links.values()) {
      guardiansOf.set(l.patientId, [...(guardiansOf.get(l.patientId) ?? []), l]);
      dependentsOf.set(l.guardianId, [...(dependentsOf.get(l.guardianId) ?? []), l.patientId]);
    }
    const verdicts = new Map<string, Verdict>();
    const pending: (typeof minors)[number][] = [];
    for (const m of minors) {
      const guardians = guardiansOf.get(m.id) ?? [];
      const hasLegal = guardians.some((g) =>
        isLegalEffective(
          {
            relationship: g.relationship as GuardianRelationship,
            isLegal: g.isLegal,
            guardianActive: g.guardianActive,
          },
          true,
        ),
      );
      if (hasLegal) verdicts.set(m.id, { kind: 'has_legal' });
      else if (m.motherUndeclared || !m.motherKey) verdicts.set(m.id, { kind: 'without_mother_name' });
      else pending.push(m);
    }
    const candidates = await this.store.motherCandidates(
      tx,
      pending.map((m) => m.motherKey!),
    );
    for (const m of pending) {
      const match = motherMatch(
        {
          id: m.id,
          birthDate: m.birthDate,
          guardianIds: (guardiansOf.get(m.id) ?? []).map((g) => g.guardianId),
          dependentIds: dependentsOf.get(m.id) ?? [],
        },
        candidates.get(m.motherKey!) ?? [],
        today,
      );
      verdicts.set(m.id, { kind: 'match', ...match });
    }
    return verdicts;
  }

  // ================================================================ gravação

  /**
   * Um lote numa transação: trava os menores e as mães (ordem fixa por id), confere cada menor de novo e liga só se a
   * procura de agora ainda der a mesma mãe. O que mudou desde a prévia é pulado.
   */
  private async linkBatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    batch: readonly PlannedLink[],
    today: string,
  ): Promise<{ linked: number; skipped: number }> {
    await this.store.lock(
      tx,
      batch.flatMap((p) => [p.childId, p.motherId]),
    );
    const rows = await tx.patient.findMany({
      where: { id: { in: batch.map((p) => p.childId) } },
      select: CHILD_SELECT,
    });
    const verdicts = await this.judge(tx, rows, today);
    let linked = 0;
    for (const p of batch) {
      const verdict = verdicts.get(p.childId);
      if (verdict?.kind !== 'match' || verdict.outcome !== 'linkable' || verdict.motherId !== p.motherId) continue;
      const created = await tx.patientGuardian.create({
        data: {
          tenantId: auth.session.tenantId,
          patientId: p.childId,
          guardianId: p.motherId,
          relationship: 'mother',
          isLegal: true,
          isFinancial: true,
          createdAt: this.clock.now(),
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'patient.guardian_linked',
          entityType: 'patient_guardian',
          entityId: created.id,
          entityLabel: null,
          changes: {
            patientId: p.childId,
            guardianId: p.motherId,
            relationship: 'mother',
            isLegal: true,
            isFinancial: true,
            newGuardian: false,
            source: 'mother_name',
          },
        },
        tx,
      );
      linked += 1;
    }
    return { linked, skipped: batch.length - linked };
  }

  // ================================================================ permissões

  /** Como a importação de pacientes (ADR-0033): `patients.write` na unidade ativa, além de `admin.data.import`. */
  private assertCanWritePatients(auth: RequestAuth): void {
    const unitId = auth.requestUnitId ?? auth.activeUnitId;
    if (!unitId || !canAccessUnit(auth.units, unitId) || !hasAt(auth.grants, unitId, 'patients.write')) {
      throw new AccessDeniedProblem('access.forbidden', { details: { permission: 'patients.write', scope: 'unit' } });
    }
  }
}
