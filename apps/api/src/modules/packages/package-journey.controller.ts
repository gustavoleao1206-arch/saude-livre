import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PACKAGE_JOURNEY_NEAR_DAYS,
  PACKAGE_JOURNEY_PAGE_SIZE,
  PackageJourneyPageSchema,
  PackageJourneyRequestSchema,
  normalizePersonName,
  type PackageJourneyRequest,
  type PackageJourneyPage,
} from '@sl/contracts';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { TenantContext } from '../../core/tenancy/tenant-context.js';
import { sql } from '../../core/tenancy/sql.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { PackageStatementService, packageAccess } from './package-statement.service.js';

type Queue = Omit<PackageJourneyPage, 'detail' | 'asOf'>;
type Detail = NonNullable<PackageJourneyPage['detail']>;

/** O item da venda é o contrato, e a chave do direito identifica cada dose mesmo após remarcações. */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'package-journeys', version: '1' })
@RequirePermission('sales.read')
export class PackageJourneyController {
  constructor(
    private readonly db: TenantDb,
    private readonly scope: TenantContext,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly statements: PackageStatementService,
  ) {}

  @Post('query')
  @HttpCode(200)
  @ApiOperation({ operationId: 'queryPackageJourneys', summary: 'Pacotes vendidos na unidade e próximas ações' })
  @ResponseSchema(PackageJourneyPageSchema, { description: 'Consulta auditada de pacotes vendidos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  query(
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Body({ schema: PackageJourneyRequestSchema }) input: PackageJourneyRequest,
  ): Promise<PackageJourneyPage> {
    const { unitId, saleItemId } = input;
    const unit = auth.units.find((u) => u.id === unitId);
    if (!unit || this.scope.require().unitId !== unitId || !hasAt(auth.grants, unitId, 'sales.read'))
      throw new ProblemException('resource.not_found');
    if (!hasAt(auth.grants, unitId, 'patients.read')) throw new ProblemException('access.forbidden');
    const now = this.clock.now();
    const access = packageAccess(auth, unitId);
    return this.db.run(
      async (tx) => {
        const [queue] = await tx.$queryRaw<Queue[]>(queryFor(input, auth.session.tenantId, now, access.appointments));
        if (!queue || (saleItemId && !queue.rows.length)) throw new ProblemException('resource.not_found');
        let detail: Detail | null = null;
        if (saleItemId && !queue.rows[0]?.incomplete && !queue.rows[0]?.review) {
          const item = await tx.saleItem.findFirst({
            where: { id: saleItemId, sale: { unitId }, itemKind: 'package' },
            select: { beneficiaryPersonId: true, packageTermId: true },
          });
          if (!item?.beneficiaryPersonId) throw new ProblemException('resource.not_found');
          const [statement] = await this.statements.packagesOf(
            tx,
            unitId,
            [item.beneficiaryPersonId],
            access,
            saleItemId,
          );
          if (!statement) throw new ProblemException('resource.not_found');
          const [term, reservations, person] = await Promise.all([
            item.packageTermId
              ? tx.packageTerm.findUnique({ where: { id: item.packageTermId }, select: { version: true } })
              : null,
            tx.appointmentItem.findMany({
              where: {
                entitlementId: { in: statement.doses.map((d) => d.entitlementId) },
                appointment: {
                  unitId: { in: access.appointments },
                  status: { in: ['scheduled', 'confirmed', 'arrived', 'in_service'] },
                },
                status: 'open',
                reservations: { some: { endedAt: null } },
              },
              select: { entitlementId: true },
            }),
            tx.patient.findUnique({ where: { id: item.beneficiaryPersonId }, select: { duplicateOfId: true } }),
          ]);
          detail = {
            personId: person?.duplicateOfId ?? item.beneficiaryPersonId,
            statement,
            termVersion: term?.version ?? null,
            reserved: reservations.flatMap((r) => (r.entitlementId ? [r.entitlementId] : [])),
          };
        }
        await this.audit.record(
          {
            ...actorOf(auth, meta.client),
            unitId,
            unitName: unit.name,
            action: 'package.journey_viewed',
            entityType: detail ? 'patient' : 'unit',
            entityId: detail?.personId ?? unitId,
            changes: { packages: queue.rows.length, detail: !!detail },
          },
          tx,
        );
        return { ...queue, asOf: now.toISOString(), detail };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

/**
 * Primeiro resolve um estado exclusivo por direito, depois agrega por contrato. Nunca multiplica as doses pelos
 * eventos de pagamento, reserva ou agenda. O alcance comercial é a unidade vendedora. Direitos utilizáveis de outra
 * unidade continuam visíveis em Meus pacotes e no contexto de venda, conforme a versão contratada e o CNPJ.
 */
function queryFor(input: PackageJourneyRequest, tenant: string, now: Date, appointments: string[]) {
  const { unitId, saleItemId } = input;
  const text = (input.text ?? '').replace(/^#/, '').trim();
  const name = normalizePersonName(text);
  const filter = {
    all: sql`TRUE`,
    today: sql`today`,
    due: sql`due`,
    expired: sql`expired > 0`,
    unscheduled: sql`unscheduled > 0`,
    completed: sql`NOT incomplete AND contracted > 0 AND applied = contracted`,
  }[input.filter ?? 'all'];
  const selected = saleItemId ? sql`AND i.id=${saleItemId}::uuid` : sql``;
  const search = text
    ? sql`AND (s.number::text=${text} OR (${!!name} AND (
    strpos(b.search_name,${name})>0 OR strpos(p.search_name,${name})>0 OR EXISTS (
      SELECT 1 FROM patient_guardians g
      JOIN patients guardian ON guardian.tenant_id=g.tenant_id AND guardian.id=g.guardian_id
      WHERE g.tenant_id=s.tenant_id AND g.patient_id=p.id AND g.ended_at IS NULL
        AND guardian.status='active' AND strpos(guardian.search_name,${name})>0
    ) OR EXISTS (
      SELECT 1 FROM patients payer WHERE payer.tenant_id=s.tenant_id AND payer.id=s.payer_person_id
      AND strpos(payer.search_name,${name})>0
    )
  )))`
    : sql``;
  return sql`
    WITH contracts AS (
      SELECT i.id, i.tenant_id, i.package_version_id, i.package_term_id,
        s.number, s.confirmed_at, s.payment_status,
        coalesce(nullif(p.social_name,''),p.full_name,'Cadastro a conferir') person,
        coalesce(k.name,'Pacote a conferir') package,
        u.timezone AS zone, (${now}::timestamptz AT TIME ZONE u.timezone)::date AS local_day,
        p.id IS NULL OR k.id IS NULL OR i.package_term_id IS NULL OR v.id IS NULL AS missing
      FROM sale_items i
      JOIN sales s ON s.tenant_id=i.tenant_id AND s.id=i.sale_id
      JOIN units u ON u.tenant_id=s.tenant_id AND u.id=s.unit_id
      LEFT JOIN patients b ON b.tenant_id=i.tenant_id AND b.id=i.beneficiary_person_id
      LEFT JOIN patients p ON p.tenant_id=i.tenant_id AND p.id=coalesce(b.duplicate_of_id,b.id)
      LEFT JOIN vaccine_packages k ON k.tenant_id=i.tenant_id AND k.id=i.package_id
      LEFT JOIN vaccine_package_versions v ON v.tenant_id=i.tenant_id AND v.id=i.package_version_id AND v.package_id=k.id
      WHERE i.tenant_id=${tenant}::uuid AND s.unit_id=${unitId}::uuid
        AND s.confirmed_at IS NOT NULL AND s.number IS NOT NULL AND i.item_kind='package' ${selected} ${search}
    ), doses AS (
      SELECT c.id AS contract_id, e.id, e.usable_until,
        CASE WHEN a.unit_id=ANY(${appointments}::uuid[]) THEN a.starts_at END AS starts_at,
        CASE WHEN e.package_item_position IS NULL THEN 'review'
             WHEN app.id IS NOT NULL AND e.status='applied' THEN 'applied'
             WHEN app.id IS NOT NULL OR e.status='applied' THEN 'review'
             WHEN e.status='cancelled' THEN 'cancelled'
             WHEN e.status='expired' OR e.usable_until < c.local_day THEN 'expired'
             WHEN a.id IS NOT NULL THEN 'scheduled'
             WHEN e.status='pending' THEN 'unscheduled'
             ELSE 'review' END AS state
      FROM contracts c
      JOIN dose_entitlements e ON e.tenant_id=c.tenant_id AND e.sale_item_id=c.id
      LEFT JOIN vaccine_applications app ON app.tenant_id=e.tenant_id AND app.entitlement_id=e.id AND app.reversed_at IS NULL
      LEFT JOIN appointment_items ai ON ai.tenant_id=e.tenant_id AND ai.entitlement_id=e.id AND ai.status='open'
      LEFT JOIN appointments a ON a.tenant_id=ai.tenant_id AND a.id=ai.appointment_id
        AND a.status IN ('scheduled','confirmed','arrived','in_service')
    ), summary AS (
      SELECT c.id AS "saleItemId", c.person, c.package AS "packageName",c.number AS "saleNumber",
        c.payment_status AS payment, c.confirmed_at, min(d.usable_until) AS "usableUntil",
        count(d.id) contracted, count(*) FILTER (WHERE state='applied') applied,
        count(*) FILTER (WHERE state='scheduled') scheduled, count(*) FILTER (WHERE state='unscheduled') unscheduled,
        count(*) FILTER (WHERE state='cancelled') cancelled, count(*) FILTER (WHERE state='expired') expired,
        count(*) FILTER (WHERE state='review') review,
        c.missing OR count(d.id)=0 OR count(DISTINCT d.usable_until)>1 OR
          (count(d.usable_until)>0 AND count(d.usable_until)<>count(d.id)) OR
          count(d.id) IS DISTINCT FROM (SELECT sum(vi.doses) FROM vaccine_package_items vi
            WHERE vi.tenant_id=c.tenant_id AND vi.version_id=c.package_version_id) AS incomplete,
        to_char((min(d.starts_at) FILTER (WHERE state='scheduled')) AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "nextAt",
        coalesce(bool_or((d.starts_at AT TIME ZONE c.zone)::date=c.local_day AND state='scheduled'),false) today,
        coalesce(bool_or(d.usable_until BETWEEN c.local_day AND c.local_day+${PACKAGE_JOURNEY_NEAR_DAYS}::int
          AND state IN ('scheduled','unscheduled')),false) due
      FROM contracts c LEFT JOIN doses d ON d.contract_id=c.id
      GROUP BY c.id, c.tenant_id, c.person, c.package, c.number, c.payment_status, c.confirmed_at,c.missing,c.package_version_id
    ), filtered AS (SELECT * FROM summary WHERE ${filter}),
    page AS (SELECT * FROM filtered ORDER BY today DESC, due DESC, "nextAt" ASC NULLS LAST, confirmed_at DESC, "saleItemId"
       LIMIT ${PACKAGE_JOURNEY_PAGE_SIZE} OFFSET ${input.offset ?? 0})
    SELECT count(*) FILTER (WHERE today)::int today, count(*) FILTER (WHERE due)::int due,
           count(*) FILTER (WHERE expired>0)::int expired, count(*) FILTER (WHERE unscheduled>0)::int unscheduled,
           (SELECT count(*)::int FROM filtered) total,
           coalesce((SELECT jsonb_agg(to_jsonb(page)-'confirmed_at' ORDER BY today DESC, due DESC, "nextAt" ASC NULLS LAST, confirmed_at DESC, "saleItemId") FROM page),'[]'::jsonb) rows
    FROM summary`;
}
