import { Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  isMinorOn,
  type VaccinationAlert,
  type VaccinationBlockCode,
  type VaccinationDoseContext,
  type VaccinationHistoryEntry,
  type VaccinationTermStatus,
} from '@sl/contracts';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { groupsOf } from '../../appointments/next-doses.js';
import { reservationOfEntitlement } from '../../appointments/reservations.js';
import { isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { personAliases } from '../../sales/sales.service.js';
import { requireUnit } from '../../stock/stock-reads.service.js';
import { ApplicationsService } from '../applications.service.js';
import { type DoseRow, doseColumns, doseJoins, doseSortKey, openDoses, personOf, toDose } from './open-doses.js';

/** Aviso de fato recente na conferência: não é regra clínica nem impede a aplicação. */
const RECENT_DAYS = 28;
const HISTORY_MAX = 50;
const DAY_MS = 86_400_000;

const LOT_BLOCKS: Record<string, VaccinationBlockCode> = {
  empty: 'lot_empty',
  pending: 'lot_pending',
  reserved: 'lot_reserved',
  blocked: 'lot_blocked',
  recalled: 'lot_recalled',
  expired: 'lot_expired',
  expired_vial: 'lot_expired_vial',
};

/**
 * Tudo o que o painel mostra antes de aplicar (ADR-0068): a pessoa, os alertas já registrados, a venda, o termo, o
 * histórico e o que impede a aplicação, com o que fazer. Abrir não reserva, não aplica e não mexe no estoque.
 */
@Injectable()
export class DoseContextService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly applications: ApplicationsService,
  ) {}

  async context(
    auth: RequestAuth,
    client: ClientInfo,
    entitlementId: string,
    unitId: string,
  ): Promise<VaccinationDoseContext> {
    const unit = requireUnit(auth, unitId, 'applications.write', 'aplicar vacinas');
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const showsPayment = (id: string) => hasAt(auth.grants, id, 'sales.read');
    return this.db.run(
      async (tx) => {
        const [row] = await tx.$queryRaw<DoseRow[]>`
          WITH ${openDoses({
            tenantId,
            now,
            at: sql`${unit.id}::uuid`,
            where: sql`e.id = ${entitlementId}::uuid`,
          })}
          SELECT ${doseColumns}, ${doseSortKey} AS sort_key FROM doses d ${doseJoins}`;
        if (!row) throw new ProblemException('application.entitlement_unavailable');
        const dose = toDose(row, showsPayment);
        const vaccine = await tx.vaccine.findUniqueOrThrow({
          where: { id: row.vaccine_id },
          select: { cardGroup: true, alsoCovers: true },
        });
        const aliases = row.person_id ? await personAliases(tx, row.person_id) : [];
        const birthDate = row.birth_date;
        const birth = isoDateOf(birthDate);
        const isMinor = birth !== null && isMinorOn(birth, todayIn(unit.timezone, now));
        const guardians = row.person_id && isMinor ? await this.applications.activeGuardians(tx, row.person_id) : [];
        const history = await this.history(tx, aliases, row.vaccine_id, new Set<string>(groupsOf(vaccine)));
        const blocks = [...(row.blocks as VaccinationBlockCode[])];
        const registry = await tx.professionalRegistry.findUnique({
          where: { tenantId_userId: { tenantId, userId: auth.user.id } },
          select: { userId: true },
        });
        if (!registry) blocks.push('registry_missing');
        if (isMinor && guardians.length === 0) blocks.push('guardian_missing');
        const reservation = await reservationOfEntitlement(tx, entitlementId);
        const lots = await this.applications.lots(tx, unit.id, unit.timezone, row.vaccine_id, reservation);
        const late = lots.length
          ? []
          : await this.applications.lateLots(tx, unit, row.vaccine_id, reservation, {
              since: this.applications.lateSince(auth, unit.id),
            });
        // Só resta o frasco que venceu: dá para registrar a dose que saiu dele antes, e a etapa do lote explica.
        if (lots.length === 0 && late.length === 0) {
          const causes = await this.applications.unavailableLots(tx, unit.id, unit.timezone, row.vaccine_id);
          blocks.push(...causes.map((c) => LOT_BLOCKS[c]!));
        }
        const sale = await this.sale(tx, entitlementId, showsPayment(row.sold_unit_id));
        const view: VaccinationDoseContext = {
          dose: { ...dose, block: blocks[0] ?? null },
          unit: { id: unit.id, name: unit.name },
          patient: row.person_id
            ? {
                ...personOf({ person_id: row.person_id, person_name: row.person_name ?? '', birth_date: birthDate }),
                isMinor,
                guardians,
              }
            : null,
          alerts: await this.alerts(tx, aliases, row.vaccine_id, todayIn(unit.timezone, now), history),
          sale,
          term: row.item_kind === 'package' ? await this.term(tx, entitlementId) : 'not_required',
          history,
          blocks,
          siblings: aliases.length ? await this.siblings(tx, tenantId, now, unit.id, entitlementId, aliases) : [],
          permissions: { backdate: hasAt(auth.grants, unit.id, 'applications.reverse'), forecast: true },
        };
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: unit.id,
            unitName: unit.name,
            action: 'vaccination_center.dose_viewed',
            entityType: 'dose_entitlement',
            entityId: entitlementId,
            entityLabel: row.vaccine_name,
            changes: { blocks },
          },
          tx,
        );
        return view;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** As doses que a pessoa já recebeu, na rede toda e fora dela: a segurança da próxima depende de ver todas. */
  private async history(
    tx: TenantTransactionClient,
    aliases: readonly string[],
    vaccineId: string,
    groups: ReadonlySet<string>,
  ): Promise<VaccinationHistoryEntry[]> {
    if (aliases.length === 0) return [];
    const rows = await tx.$queryRaw<
      {
        id: string;
        source: 'application' | 'external';
        vaccine_id: string | null;
        vaccine_name: string;
        dose: string;
        on: Date;
        place: string;
        lot_number: string | null;
        card_group: string | null;
        also_covers: string[];
      }[]
    >`
      SELECT * FROM (
        SELECT a.id, 'application' AS source, a.vaccine_id, v.name AS vaccine_name, a.dose,
               (a.applied_at AT TIME ZONE u.timezone)::date AS "on", u.name AS place, l.lot_number, v.card_group,
               v.also_covers
          FROM vaccine_applications a
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
         WHERE a.patient_person_id = ANY (${[...aliases]}::uuid[]) AND a.reversed_at IS NULL
        UNION ALL
        SELECT x.id, 'external', x.vaccine_id, x.vaccine_name, x.dose, x.applied_on, coalesce(x.place_name, 'Outro local'),
               x.lot_number, x.card_group, x.also_covers
          FROM external_doses x
         WHERE x.patient_person_id = ANY (${[...aliases]}::uuid[]) AND x.voided_at IS NULL) h
       ORDER BY h."on" DESC, h.id DESC LIMIT ${HISTORY_MAX}`;
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      vaccineName: r.vaccine_name,
      dose: r.dose as ApplicationDose,
      on: isoDateOf(r.on)!,
      place: r.place,
      lotNumber: r.lot_number,
      sameSeries:
        r.vaccine_id === vaccineId ||
        groupsOf({ cardGroup: r.card_group, alsoCovers: r.also_covers }).some((g) => groups.has(g)),
    }));
  }

  /** Só o que está registrado: reações, triagem de risco e a mesma vacina há poucos dias. */
  private async alerts(
    tx: TenantTransactionClient,
    aliases: readonly string[],
    vaccineId: string,
    today: string,
    history: readonly VaccinationHistoryEntry[],
  ): Promise<VaccinationAlert[]> {
    if (aliases.length === 0) return [];
    const rows = await tx.$queryRaw<{ kind: 'reaction' | 'screening_risk'; on: Date; vaccine_name: string }[]>`
      SELECT 'reaction' AS kind, (n.onset_at AT TIME ZONE u.timezone)::date AS "on", v.name AS vaccine_name
        FROM adverse_events x
        JOIN vaccine_applications a ON a.tenant_id = x.tenant_id AND a.id = x.application_id
        JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
        JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
        JOIN LATERAL (SELECT y.onset_at FROM adverse_event_entries y
                       WHERE y.tenant_id = x.tenant_id AND y.event_id = x.id ORDER BY y.seq DESC LIMIT 1) n ON true
       WHERE x.patient_person_id = ANY (${[...aliases]}::uuid[])
      UNION ALL
      SELECT 'screening_risk', (a.applied_at AT TIME ZONE u.timezone)::date, v.name
        FROM vaccine_applications a
        JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
        JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
       WHERE a.patient_person_id = ANY (${[...aliases]}::uuid[]) AND a.reversed_at IS NULL
         AND 'screening_risk' = ANY (a.alerts)
       ORDER BY 1, 2 DESC LIMIT 20`;
    const recent = await tx.$queryRaw<{ on: Date; vaccine_name: string }[]>`
      SELECT max((a.applied_at AT TIME ZONE u.timezone)::date) AS "on", v.name AS vaccine_name
        FROM vaccine_applications a
        JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
        JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
       WHERE a.patient_person_id = ANY (${[...aliases]}::uuid[]) AND a.vaccine_id = ${vaccineId}::uuid
         AND a.reversed_at IS NULL
       GROUP BY v.name`;
    const limit = new Date(Date.parse(`${today}T00:00:00Z`) - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10);
    const external = history.find((h) => h.source === 'external' && h.sameSeries && h.on > limit);
    return [
      ...rows.map((r) => ({ kind: r.kind, on: isoDateOf(r.on)!, vaccineName: r.vaccine_name })),
      ...recent
        .map((r) => ({ kind: 'same_vaccine_recent' as const, on: isoDateOf(r.on)!, vaccineName: r.vaccine_name }))
        .filter((r) => r.on > limit),
      ...(external
        ? [{ kind: 'same_vaccine_recent' as const, on: external.on, vaccineName: external.vaccineName }]
        : []),
    ];
  }

  /** Quem comprou e quem responde pelo pagamento: os nomes só para quem lê as vendas da unidade que vendeu. */
  private async sale(
    tx: TenantTransactionClient,
    entitlementId: string,
    showsPeople: boolean,
  ): Promise<VaccinationDoseContext['sale']> {
    const [r] = await tx.$queryRaw<
      { number: number | null; sold_at: Date; buyer: string | null; responsible: string | null }[]
    >`
      SELECT s.number, coalesce(s.confirmed_at, s.created_at) AS sold_at,
             coalesce(b.social_name, b.full_name, c.trade_name, c.corporate_name) AS buyer,
             coalesce(d.social_name, d.full_name) AS responsible
        FROM dose_entitlements e
        JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
        LEFT JOIN patients b ON b.tenant_id = s.tenant_id AND b.id = s.payer_person_id
        LEFT JOIN client_companies c ON c.tenant_id = s.tenant_id AND c.id = s.company_id
        LEFT JOIN package_contracts k ON k.tenant_id = e.tenant_id AND k.sale_item_id = e.sale_item_id
        LEFT JOIN patients d ON d.tenant_id = k.tenant_id AND d.id = k.debt_assumed_by_person_id
       WHERE e.id = ${entitlementId}::uuid`;
    return {
      number: r?.number ?? 0,
      soldAt: (r?.sold_at ?? this.clock.now()).toISOString(),
      buyer: showsPeople ? (r?.buyer ?? null) : null,
      financialResponsible: showsPeople ? (r?.responsible ?? r?.buyer ?? null) : null,
      showsPeople,
    };
  }

  private async term(tx: TenantTransactionClient, entitlementId: string): Promise<VaccinationTermStatus> {
    const [r] = await tx.$queryRaw<{ status: string }[]>`
      SELECT t.status FROM package_term_documents t
        JOIN dose_entitlements e ON e.tenant_id = t.tenant_id AND e.sale_item_id = t.sale_item_id
       WHERE e.id = ${entitlementId}::uuid ORDER BY t.sent_at DESC, t.id DESC LIMIT 1`;
    return (r?.status as VaccinationTermStatus | undefined) ?? 'not_sent';
  }

  /** As outras doses em aberto da pessoa que valem nesta unidade, de qualquer unidade que as vendeu. */
  private async siblings(
    tx: TenantTransactionClient,
    tenantId: string,
    now: Date,
    unitId: string,
    entitlementId: string,
    aliases: readonly string[],
  ): Promise<VaccinationDoseContext['siblings']> {
    const rows = await tx.$queryRaw<(DoseRow & { same_item: boolean })[]>`
      WITH ${openDoses({
        tenantId,
        now,
        at: sql`${unitId}::uuid`,
        where: sql`e.beneficiary_person_id = ANY (${[...aliases]}::uuid[]) AND e.id <> ${entitlementId}::uuid`,
      })}
      SELECT ${doseColumns}, ${doseSortKey} AS sort_key, me.id IS NOT NULL AS same_item FROM doses d ${doseJoins}
        LEFT JOIN dose_entitlements me ON me.id = ${entitlementId}::uuid AND me.sale_item_id = d.sale_item_id
         AND me.package_item_position IS NOT DISTINCT FROM d.position
       WHERE cardinality(d.blocks) = 0
       ORDER BY sort_key, d.id LIMIT 50`;
    return rows.map((r) => ({
      entitlementId: r.id,
      vaccineName: r.vaccine_name,
      number: r.dose_index,
      count: Math.max(r.dose_count, r.dose_index),
      day: isoDateOf(r.day),
      waiting: r.waiting,
      sameItem: r.same_item,
    }));
  }
}
