import {
  SaleOtherUnitQuerySchema,
  SaleOtherUnitListSchema,
  type SaleOtherUnitQueryParsed,
  type SaleOtherUnitList,
} from '@sl/contracts';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { notedDoseStands } from '../fiscal/fiscal-notes.js';
import { SalePaymentsService } from './sale-payments.service.js';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UuidSchema,
  OFFICIAL_RECORD_REVIEW_CODES,
  normalizePersonName,
  SalesDeskPageSchema,
  SalesDeskRequestSchema,
  type SalesDeskRequest,
  type SalesDeskPage,
} from '@sl/contracts';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { TenantContext } from '../../core/tenancy/tenant-context.js';
import { sql } from '../../core/tenancy/sql.js';
import { officialEventAtSql } from '../official-records/official-records-query.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { salesDeskEnabled } from './sales-desk-settings.js';
import { unitDayRange } from './sales.service.js';

@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'sales-desk', version: '1' })
@RequirePermission('sales.read')
export class SalesDeskController {
  constructor(
    private readonly payments: SalePaymentsService,
    private readonly db: TenantDb,
    private readonly scope: TenantContext,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'SALES_DESK_UNITS'>,
  ) {}
  @Post('counter')
  @HttpCode(200)
  @RequirePermission('sales.cash.operate')
  @ApiOperation({
    operationId: 'queryCounter',
    summary: 'Recebimento entre unidades do mesmo CNPJ, sem identificador da pessoa na URL',
  })
  @ResponseSchema(SaleOtherUnitListSchema, { description: 'Consulta de caixa auditada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  counter(
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Body({ schema: SaleOtherUnitQuerySchema }) q: SaleOtherUnitQueryParsed,
  ): Promise<SaleOtherUnitList> {
    if (this.scope.require().unitId !== q.unitId || !salesDeskEnabled(this.env.SALES_DESK_UNITS, q.unitId))
      throw new ProblemException('resource.not_found');
    return this.payments.findForCounter(auth, meta.client, q);
  }
  @Post('query')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'querySalesDesk',
    summary: 'Indicadores e atendimentos da unidade, sem termos pessoais na URL',
  })
  @ResponseSchema(SalesDeskPageSchema, { description: 'Fila do balcão, com acesso por finalidade' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  query(
    @CurrentAuth() auth: RequestAuth,
    @Body({ schema: SalesDeskRequestSchema }) q: SalesDeskRequest,
  ): Promise<SalesDeskPage> {
    const { unitId } = q;
    const can = (p: string) => hasAt(auth.grants, unitId, p);
    const unit = auth.units.find((u) => u.id === unitId);
    if (
      !unit ||
      this.scope.require().unitId !== unitId ||
      !can('sales.read') ||
      !salesDeskEnabled(this.env.SALES_DESK_UNITS, unitId)
    )
      throw new ProblemException('resource.not_found');
    const people = can('patients.read'),
      companies = can('companies.read'),
      agenda = can('appointments.read'),
      clinical = can('applications.read'),
      fiscal = can('fiscal.read');
    if ((q.personId && !people) || (q.companyId && !companies)) throw new ProblemException('access.forbidden');
    const now = this.clock.now();
    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: unit.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return this.db.run(async (tx) => {
      const day = await unitDayRange(tx, auth, unitId, today, today);
      const range = await unitDayRange(tx, auth, unitId, q.from, q.to);
      const params = {
        tenant: auth.session.tenantId,
        unitId,
        people,
        companies,
        agenda,
        clinical,
        fiscal,
        now,
        day,
        range,
      };
      const [result] = await tx.$queryRaw<Omit<SalesDeskPage, 'asOf'>[]>(deskQuery(q, params));
      if (!result) throw new ProblemException('resource.not_found');
      // Datas dentro do JSON do PostgreSQL trazem o deslocamento. A API responde sempre em UTC.
      for (const row of result.rows) {
        row.at = new Date(row.at).toISOString();
        for (const entry of [row.fiscal, row.rnds]) {
          if (!entry) continue;
          for (const key of ['updated', 'deadline', 'next', 'lastAttempt'] as const) {
            const stamp = entry[key];
            if (stamp) entry[key] = new Date(stamp).toISOString();
          }
        }
      }
      // A cronologia clínica só é lida quando se abre um atendimento. Nenhum identificador
      // de paciente, lote, payload ou motivo clínico sai do domínio de aplicações.
      if (q.saleId && result.rows.length === 1 && (clinical || agenda)) {
        const rows = await tx.$queryRaw<{ at: Date; who: string; label: string; appointmentId: string | null }[]>`
      WITH related AS (
       SELECT id,sale_item_id FROM dose_entitlements WHERE sale_id=${q.saleId}::uuid AND sold_unit_id=${unitId}::uuid
      ), contacts AS (
       SELECT DISTINCT a.id,a.starts_at,a.status,a.created_by
       FROM appointments a JOIN appointment_items i ON i.appointment_id=a.id
       WHERE ${agenda} AND a.unit_id=${unitId}::uuid AND (
        i.entitlement_id IN (SELECT id FROM related) OR i.id IN (SELECT source_appointment_item_id FROM sale_items WHERE sale_id=${q.saleId}::uuid)
       )
      ), events AS (
       SELECT v.applied_at AS at, v.applied_by AS actor,'Sala · Aplicação registrada' AS label,NULL::uuid AS appointment
       FROM vaccine_applications v JOIN related d ON d.id=v.entitlement_id WHERE ${clinical} AND v.unit_id=${unitId}::uuid
       UNION ALL
       SELECT v.reversed_at,v.reversed_by,'Sala · Estorno clínico',NULL
       FROM vaccine_applications v JOIN related d ON d.id=v.entitlement_id WHERE ${clinical} AND v.unit_id=${unitId}::uuid AND v.reversed_at IS NOT NULL
       UNION ALL
       SELECT starts_at,created_by,'Agenda · '||CASE status WHEN 'confirmed' THEN 'Confirmado' WHEN 'arrived' THEN 'Chegada registrada'
        WHEN 'completed' THEN 'Atendido' WHEN 'cancelled' THEN 'Cancelado' WHEN 'rescheduled' THEN 'Remarcado'
        WHEN 'left' THEN 'Saiu' WHEN 'no_show' THEN 'Falta' WHEN 'in_service' THEN 'Em atendimento' ELSE 'Agendado' END,id FROM contacts
      )
      SELECT e.at,coalesce(u.name,'Equipe') AS who,e.label,e.appointment AS "appointmentId" FROM events e LEFT JOIN users u ON u.id=e.actor ORDER BY e.at`;
        result.events = rows.map((e) => ({ ...e, at: e.at.toISOString() }));
      }
      return { ...result, asOf: now.toISOString() };
    });
  }
}

type Bounds = { gte?: Date; lt?: Date };
interface Scope {
  tenant: string;
  unitId: string;
  people: boolean;
  companies: boolean;
  agenda: boolean;
  clinical: boolean;
  fiscal: boolean;
  now: Date;
  day: Bounds;
  range: Bounds;
}

// Uma leitura MVCC para cartões e linhas. Cada grupo é reduzido antes dos JOINs,
// para que duas doses ou parcelas da mesma venda nunca multipliquem o atendimento.
function deskQuery(
  q: SalesDeskRequest,
  { tenant, unitId, people, companies, agenda, clinical, fiscal, now, day, range }: Scope,
) {
  const empty = sql``;
  const text = (q.text ?? '').replace(/^#/, '').trim();
  const name = normalizePersonName(text);
  const selected = {
    today: sql`is_today`,
    open: sql`is_open`,
    late: sql`is_late`,
    room: sql`waiting>0`,
    issues: sql`has_issue`,
    all: sql`TRUE`,
  }[q.quick ?? 'all'];
  const search = text
    ? sql`AND (
   number::text=${text} OR (${agenda && UuidSchema.safeParse(text).success} AND (id::text=${text.toLowerCase()} OR EXISTS(SELECT 1 FROM appointment_items i JOIN appointments a ON a.id=i.appointment_id
   LEFT JOIN dose_entitlements de ON de.id=i.entitlement_id
   WHERE a.unit_id=uid AND a.id::text=${text.toLowerCase()} AND (de.sale_id=queue.id OR EXISTS (
     SELECT 1 FROM sale_items it WHERE it.sale_id=queue.id AND it.source_appointment_item_id=i.id)))))
   OR (${companies} AND strpos(lower(company),lower(${text}))>0)
   OR (${people && !!name} AND (strpos(person,${name})>0 OR queue.id IN (
    SELECT it.sale_id FROM sale_items it JOIN patients b ON b.id=it.beneficiary_person_id
    WHERE it.tenant_id=${tenant}::uuid AND strpos(b.search_name,${name})>0)))
   OR (${agenda} AND appointment IS NOT NULL AND (to_char(at AT TIME ZONE zone,'HH24:MI')=${text} OR 'agendamento' LIKE ${name + '%'} AND ${!!name}))
 )`
    : empty;
  return sql`
 WITH scope AS (SELECT ${tenant}::uuid tid,${unitId}::uuid uid,${now}::timestamptz instant,
 ${day.gte}::timestamptz d1,${day.lt}::timestamptz d2, timezone zone FROM units WHERE id=${unitId}::uuid),
 sales_here AS (
   SELECT s.id,s.tenant_id,s.number,s.status,s.billing,s.created_at,s.confirmed_at,s.legal_entity_id,s.payment_status,s.package_note_timing,s.total,s.paid_total,s.company_id,s.payer_person_id, greatest(0.00,s.total-s.paid_total+s.refunded_total+s.refund_pending_total) balance
   FROM sales s,scope WHERE s.tenant_id=tid AND s.unit_id=uid
   ${q.saleId ? sql`AND s.id=${q.saleId}::uuid` : empty}
   ${q.status ? sql`AND s.status=${q.status}` : empty}
   ${q.payment ? sql`AND s.payment_status=${q.payment}` : empty}
   ${q.operatorId ? sql`AND s.created_by=${q.operatorId}::uuid` : empty}
   ${q.companyId ? sql`AND s.company_id=${q.companyId}::uuid` : empty}
   ${q.personId ? sql`AND (s.payer_person_id=${q.personId}::uuid OR EXISTS(SELECT 1 FROM sale_items i WHERE i.sale_id=s.id AND i.beneficiary_person_id=${q.personId}::uuid))` : empty}
 ), rights_here AS (
   SELECT d.* FROM dose_entitlements d JOIN sales_here s ON s.id=d.sale_id AND s.tenant_id=d.tenant_id
 ), slots AS (
   SELECT i.entitlement_id, min(a.starts_at) starts_at FROM appointment_items i
   JOIN appointments a ON a.id=i.appointment_id CROSS JOIN scope
   WHERE i.tenant_id=tid AND i.status='open' AND i.entitlement_id IS NOT NULL AND a.tenant_id=tid AND a.unit_id=uid
    AND a.status IN ('scheduled','confirmed','arrived','in_service')
   GROUP BY i.entitlement_id
 ), doses AS (
  SELECT d.sale_id, count(*) FILTER (WHERE d.status<>'cancelled') doses,
  count(*) FILTER (WHERE d.status='applied') applied,
  count(*) FILTER (WHERE d.status IN ('pending','scheduled','reserved') AND
   (d.application_unit_id IS NULL OR d.application_unit_id=uid) AND
   (d.usable_until IS NULL OR d.usable_until >= (instant AT TIME ZONE zone)::date)
   AND (CASE WHEN slot.starts_at IS NOT NULL THEN slot.starts_at>=d1 AND slot.starts_at<d2 ELSE d.intent='immediate' END)) waiting,
  count(*) FILTER (WHERE d.status IN ('pending','scheduled','reserved')) planned
  FROM rights_here d CROSS JOIN scope
  LEFT JOIN slots slot ON slot.entitlement_id=d.id GROUP BY d.sale_id
 ), by_dose AS MATERIALIZED (
  -- ADR-0055 §4: a nota do pacote por dose. A da venda cobre só o que não é pacote. O valor de uma dose só muda depois
  -- da nota se outra dose do pacote saiu (repriced); sem isso, o rateio não precisa ser refeito a cada abertura.
  SELECT s.id sale_id,s.total-coalesce((SELECT sum(i.total) FROM sale_items i WHERE i.tenant_id=s.tenant_id AND i.sale_id=s.id AND i.item_kind='package'),0) note_amount,
   EXISTS(SELECT 1 FROM dose_entitlements e WHERE e.tenant_id=s.tenant_id AND e.sale_id=s.id AND e.package_item_position IS NOT NULL AND e.status='cancelled') repriced
  FROM sales_here s WHERE ${fiscal} AND s.package_note_timing='application'
 ), dose_notes AS MATERIALIZED (
  SELECT b.sale_id,e.id entitlement_id,a.id application_id,i.total>0 AND coalesce(e.allocated_amount,e.list_price,0)>0 billable
  FROM by_dose b CROSS JOIN scope JOIN dose_entitlements e ON e.tenant_id=tid AND e.sale_id=b.sale_id AND e.package_item_position IS NOT NULL
  JOIN sale_items i ON i.tenant_id=tid AND i.id=e.sale_item_id
  LEFT JOIN vaccine_applications a ON a.tenant_id=tid AND a.entitlement_id=e.id AND a.reversed_at IS NULL
 ), repriced AS MATERIALIZED (
  SELECT x.entitlement_id,x.amount FROM by_dose b CROSS JOIN scope CROSS JOIN LATERAL sale_dose_amounts(tid,b.sale_id) x WHERE b.repriced
 ), notes_here AS MATERIALIZED (
  SELECT DISTINCT f.sale_id,f.entitlement_id FROM by_dose b CROSS JOIN scope JOIN fiscal_documents f ON f.tenant_id=tid AND f.sale_id=b.sale_id
  -- A cancelada não vale, e a que parou no estorno não cobre a dose aplicada de novo.
  WHERE f.status<>'cancelled' AND NOT (f.status='rejected' AND coalesce(f.rejection_code='DOSE-ESTORNADA',false))
 ), gaps AS (
  SELECT b.sale_id,(b.note_amount>0 AND n.sale_id IS NULL) OR coalesce(m.missing,false) missing
  FROM by_dose b LEFT JOIN notes_here n ON n.sale_id=b.sale_id AND n.entitlement_id IS NULL
  LEFT JOIN (SELECT d.sale_id,bool_or(x.entitlement_id IS NULL) missing FROM dose_notes d LEFT JOIN notes_here x ON x.entitlement_id=d.entitlement_id
   WHERE d.application_id IS NOT NULL AND d.billable GROUP BY d.sale_id) m ON m.sale_id=b.sale_id
 ), docs AS (
  -- Com mais de uma nota, a que pede atenção primeiro. A dose estornada antes de emitir não tem nota a cobrar.
  SELECT DISTINCT ON (f.sale_id) f.* FROM (
   SELECT f.id,f.sale_id,f.kind,f.amount,f.status,f.attempts,f.updated_at,f.created_at,f.environment,f.rejection_code,f.next_attempt_at,
    f.status='authorized' AND CASE WHEN f.entitlement_id IS NULL THEN f.amount<>coalesce(b.note_amount,s.total)
     ELSE d.application_id IS NULL OR coalesce(f.amount<>x.amount,false) OR EXISTS(SELECT 1 FROM fiscal_document_snapshot_items n
      WHERE n.tenant_id=tid AND n.snapshot_id=f.snapshot_id AND n.application_id<>d.application_id
       AND NOT ${notedDoseStands(sql`n.application_id`, sql`d.application_id`, sql`scope.zone`)}) END differs
   FROM fiscal_documents f JOIN sales_here s ON s.id=f.sale_id AND s.legal_entity_id=f.legal_entity_id CROSS JOIN scope
   LEFT JOIN by_dose b ON b.sale_id=f.sale_id LEFT JOIN dose_notes d ON d.entitlement_id=f.entitlement_id
   LEFT JOIN repriced x ON x.entitlement_id=f.entitlement_id
   WHERE ${fiscal} AND f.tenant_id=tid AND f.unit_id=uid AND NOT (f.status='rejected' AND coalesce(f.rejection_code='DOSE-ESTORNADA',false))) f
  ORDER BY f.sale_id,(f.status<>'cancelled') DESC,(f.status='rejected' OR f.differs) DESC,(f.status='queued') DESC,f.created_at DESC,f.id DESC
 ), events AS (
  SELECT d.sale_id,r.id,r.kind,r.status,r.created_at,r.environment,r.last_error_code,r.external_id,r.updated_at,r.last_attempt_at,r.attempts,r.next_attempt_at,r.deadline_hours, ${officialEventAtSql(sql`r`, null, sql`r.created_at`)} + r.deadline_hours*interval '1 hour' deadline
  FROM rnds_outbox r JOIN vaccine_applications a ON a.id=r.application_id JOIN rights_here d ON d.id=a.entitlement_id,scope
  WHERE ${clinical} AND a.tenant_id=tid AND r.tenant_id=tid AND a.unit_id=uid AND r.unit_id=uid
 ), transmission AS (
  SELECT DISTINCT ON (sale_id) e.* FROM events e ORDER BY sale_id,
    (e.status IN ('pending','processing','error')) DESC,
    CASE WHEN e.status IN ('pending','processing','error') THEN e.deadline END, e.created_at DESC, e.id DESC
 ), queue AS (
  SELECT s.id,s.created_at AS at,s.number,s.status,s.payment_status AS payment,s.billing,s.total::text,s.balance::text,
   CASE WHEN s.company_id IS NOT NULL THEN COALESCE(c.trade_name,c.corporate_name,'Empresa')
    ELSE COALESCE(p.social_name,p.full_name,'Pessoa') END AS name,
   p.search_name AS person,concat_ws(' ',c.trade_name,c.corporate_name) company,
   NULL::text appointment,coalesce(d.doses,0) doses,coalesce(d.applied,0) applied,
   coalesce(d.waiting,0) waiting,coalesce(d.planned,0) planned,
   s.status='confirmed' AND s.billing='counter' AND s.balance>0 is_open,
   s.status='confirmed' AND s.billing='counter' AND s.balance>0 AND s.paid_total=0 AND s.confirmed_at<instant-interval '24 hours' is_late,
   CASE WHEN ${fiscal} THEN jsonb_build_object(
    'id',f.id,'state',CASE WHEN f.status IN ('rejected','queued') AND f.rejection_code IN ('NFSE-CONFERIR','NFSE-FILA-ANTIGA') THEN 'review'
       WHEN f.differs THEN 'amount_review'
       WHEN g.missing AND s.status='confirmed' AND s.payment_status IN ('paid','partially_refunded') AND coalesce(fs.enabled,false) THEN 'review'
       WHEN f.status='authorized' AND f.environment IS DISTINCT FROM 'production' THEN coalesce(f.environment,'review')
       WHEN (f.status IS NULL OR f.status='queued') AND NOT coalesce(fs.enabled,false) THEN 'disabled'
       WHEN f.id IS NULL AND g.sale_id IS NULL AND s.status='confirmed' AND s.payment_status IN ('paid','partially_refunded') AND s.total>0 THEN 'review' ELSE coalesce(f.status,'waiting') END,
    'updated',f.updated_at,'next',CASE WHEN f.status='queued' THEN f.next_attempt_at END,'attempts',coalesce(f.attempts,0),'deadline',NULL,'kind',f.kind,
    'attention',coalesce(f.status='rejected' OR f.differs OR (f.status='queued' AND f.rejection_code='NFSE-CONFERIR'),false) OR (coalesce(g.missing,f.id IS NULL AND s.total>0) AND s.status='confirmed' AND s.payment_status IN ('paid','partially_refunded')) OR coalesce(f.status='queued' AND NOT coalesce(fs.enabled,false),false)) END fiscal,
   CASE WHEN r.id IS NOT NULL THEN jsonb_build_object(
    'id',r.id,'state',CASE WHEN r.status IN ('pending','error') AND r.last_error_code=ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]) THEN 'review'
      WHEN r.status='confirmed' AND r.environment IS DISTINCT FROM 'production' THEN coalesce(r.environment,'review')
      WHEN r.status='confirmed' AND r.external_id IS NULL THEN 'review' ELSE r.status END,
    'updated',r.updated_at,'lastAttempt',r.last_attempt_at,'next',CASE WHEN r.status='pending' THEN r.next_attempt_at END,'attempts',r.attempts,'kind',r.kind,
    'deadline',CASE WHEN r.status IN ('error','processing','pending') THEN r.deadline END,
    'attention',r.status='error' OR (r.status='pending' AND coalesce(r.last_error_code=ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]),false)) OR (r.status IN ('pending','processing') AND r.deadline<=instant+CASE WHEN r.deadline_hours=360 THEN interval '24 hours' ELSE interval '2 hours' END)) END rnds
  FROM sales_here s CROSS JOIN scope
  LEFT JOIN patients p ON ${people} AND p.id=s.payer_person_id AND p.tenant_id=tid
  LEFT JOIN client_companies c ON ${companies} AND c.id=s.company_id AND c.tenant_id=tid
  LEFT JOIN doses d ON d.sale_id=s.id LEFT JOIN docs f ON f.sale_id=s.id LEFT JOIN gaps g ON g.sale_id=s.id
  LEFT JOIN fiscal_settings fs ON ${fiscal} AND fs.tenant_id=tid AND fs.legal_entity_id=s.legal_entity_id
  LEFT JOIN transmission r ON r.sale_id=s.id
  UNION ALL
  SELECT a.id,a.starts_at,NULL,NULL,NULL,NULL,NULL,NULL,coalesce(p.social_name,p.full_name,'Agendamento'),p.search_name,NULL,
   a.status,0,0,0,0,false,false,NULL,NULL
  FROM appointments a CROSS JOIN scope LEFT JOIN patients p ON ${people} AND p.id=a.patient_id AND p.tenant_id=tid
  WHERE ${agenda && !q.status && !q.payment && !q.saleId && !q.companyId && !q.operatorId}
    AND a.tenant_id=tid AND a.unit_id=uid AND a.status IN ('scheduled','confirmed','arrived','in_service')
    ${q.personId ? sql`AND a.patient_id=${q.personId}::uuid` : empty}
    AND EXISTS(SELECT 1 FROM appointment_items i WHERE i.appointment_id=a.id AND i.status='open' AND i.entitlement_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM sale_items it JOIN sales s ON s.id=it.sale_id WHERE it.tenant_id=tid AND it.source_appointment_item_id=i.id
      AND s.unit_id=uid AND s.status IN ('draft','awaiting_approval','confirmed') AND it.cancelled_quantity<it.quantity))
 ), filtered AS (
  SELECT queue.*,at>=d1 AND at<d2 is_today,
   coalesce((fiscal->>'attention')::boolean,false) OR coalesce((rnds->>'attention')::boolean,false) has_issue
   FROM queue CROSS JOIN scope WHERE TRUE
   ${range.gte ? sql`AND at>=${range.gte}` : empty}
   ${range.lt ? sql`AND at<${range.lt}` : empty}
   ${search}
 ), page AS (
   SELECT * FROM filtered WHERE ${selected}
   ORDER BY is_today DESC, (appointment IS NOT NULL AND is_today) DESC,(appointment IS NOT NULL AND NOT is_today) ASC, CASE WHEN appointment IS NOT NULL AND is_today THEN at END ASC,at DESC,id DESC OFFSET ${q.offset ?? 0} LIMIT 25
 )
 SELECT count(*) FILTER (WHERE is_today)::int today, count(*) FILTER (WHERE is_open)::int open,
 count(*) FILTER (WHERE waiting>0)::int room, count(*) FILTER (WHERE has_issue)::int issues,
 count(*) FILTER (WHERE ${selected})::int total,
 COALESCE((SELECT jsonb_agg((to_jsonb(page)-ARRAY['person','company','is_today','is_late','is_open','has_issue'])||
   jsonb_build_object('items', CASE WHEN appointment IS NOT NULL THEN 'Agendamento' ELSE
    COALESCE((SELECT string_agg(coalesce(pk.name,v.name,svc.name,'Item')||CASE WHEN it.quantity-it.cancelled_quantity>1 THEN ' × '||(it.quantity-it.cancelled_quantity)::text ELSE '' END, ', ' ORDER BY it.position)
      FROM sale_items it LEFT JOIN vaccines v ON v.id=it.vaccine_id LEFT JOIN sale_services svc ON svc.id=it.service_id
      LEFT JOIN vaccine_packages pk ON pk.id=it.package_id WHERE it.sale_id=page.id AND it.quantity>it.cancelled_quantity),'Sem itens ativos') END)) FROM page),'[]'::jsonb) rows
 FROM filtered`;
}
