import {
  normalizePersonName,
  OFFICIAL_RECORD_REVIEW_CODES,
  OFFICIAL_RECORD_STATE_GROUP,
  type OfficialRecordState,
  OfficialRecordSearchRequestSchema,
  RNDS_IMMUNOBIOLOGICALS,
  RNDS_MANUFACTURERS,
  RNDS_PRIVATE_COMBINATIONS,
} from '@sl/contracts';
import type { z } from 'zod';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { joinSql, type Sql, sql } from '../../core/db/sql.js';
import type { RiaMissing } from './ria-bundle.js';
import type { RndsChannelView } from './rnds-channel.service.js';
import { RNDS_DUPLICATE_CODE, RNDS_EXHAUSTED_CODE } from './rnds-errors.js';

export type OfficialRecordSearchInput = z.output<typeof OfficialRecordSearchRequestSchema>;
export type OfficialRecordFilter = Pick<
  OfficialRecordSearchInput,
  'search' | 'vaccineId' | 'vaccinatorId' | 'from' | 'to'
> & {
  readonly unitIds: readonly string[];
  readonly applicationId?: string;
  /** Só o que ainda não terminou: o sino relê a cada pouco e não precisa passar por todo o histórico da unidade. */
  readonly unfinished?: boolean;
};

/** Uma linha por aplicação, com a situação já calculada. */
export interface OfficialRecordRow {
  application_id: string;
  unit_id: string;
  unit_name: string;
  timezone: string;
  applied_at: Date;
  created_at: Date;
  reversed_at: Date | null;
  dose: string;
  route: string;
  site: string;
  person_id: string;
  person_name: string;
  cpf_ciphertext: Uint8Array | null;
  cns_ciphertext: Uint8Array | null;
  vaccine_id: string;
  vaccine_name: string;
  product_id: string;
  manufacturer: string;
  lot_number: string;
  lot_expires_on: Date;
  vaccinator_id: string;
  vaccinator_name: string;
  has_context: boolean;
  register_status: string;
  /** A linha da fila que está em curso (ou a última), a que explica a situação. */
  active_kind: string;
  active_id: string;
  active_status: string;
  active_code: string | null;
  active_message: string | null;
  active_next: Date;
  attempts: number;
  last_attempt_at: Date | null;
  environment: string | null;
  external_id: string | null;
  /** A aplicação anterior da mesma dose, cujo registro ainda segura este. */
  previous_id: string | null;
  register_decision: string | null;
  /** (ADR-0072) O registro original que esta correção continua, e em que pé ele está na RNDS (`correctionSql`). */
  corrects_id: string | null;
  correction: Correction | null;
  /** O registro saiu (ou está saindo) como retificação do original, com o identificador local dele. */
  substitution: boolean;
  rectifies_id: string | null;
  corrected_by: string | null;
  missing: RiaMissing[];
  state: OfficialRecordState;
  deadline_at: Date | null;
  bucket: number;
  sort_key: string;
}

const ACTIVE_VACCINES = RNDS_IMMUNOBIOLOGICALS.filter((i) => !i.inactive).map((i) => i.code);
const MANUFACTURERS = RNDS_MANUFACTURERS.map((m) => m.code);
/** As situações com prazo correndo. A anterior ao início pode já estar registrada por outra via: sem prazo aqui. */
const RUNNING = (Object.keys(OFFICIAL_RECORD_STATE_GROUP) as OfficialRecordState[]).filter(
  (s) => s !== 'before_start' && ['action', 'processing', 'review'].includes(OFFICIAL_RECORD_STATE_GROUP[s] ?? ''),
);
const inGroup = (group: string) =>
  (Object.keys(OFFICIAL_RECORD_STATE_GROUP) as OfficialRecordState[]).filter(
    (s) => OFFICIAL_RECORD_STATE_GROUP[s] === group,
  );

/** Avisa com 2 horas (sala com conexão) ou com 24 horas (sala sem conexão, prazo de 15 dias). */
const SOON = sql`CASE WHEN x.deadline_hours = 360 THEN interval '24 hours' ELSE interval '2 hours' END`;
export const lateSql = (now: Date): Sql => sql`(x.deadline_at IS NOT NULL AND x.deadline_at <= ${now})`;
export const soonSql = (now: Date): Sql =>
  sql`(x.deadline_at IS NOT NULL AND x.deadline_at > ${now} AND x.deadline_at <= ${now}::timestamptz + ${SOON})`;

/** O que falta no cadastro, lido agora: some da lista assim que alguém corrige. */
const MISSING = sql`array_remove(ARRAY[
  CASE WHEN p.cpf_ciphertext IS NULL AND p.cns_ciphertext IS NULL THEN 'patient_identifier' END,
  CASE WHEN un.cnes IS NULL THEN 'unit_cnes' END,
  CASE WHEN coalesce(pr.cns_ciphertext, a.vaccinator_cns_ciphertext) IS NULL THEN 'professional_cns' END,
  CASE WHEN NOT coalesce(coalesce(vp.sipni_code, v.sipni_code) = ANY(${ACTIVE_VACCINES}::text[]), false)
       THEN 'sipni_code' END,
  CASE WHEN NOT coalesce(vp.rnds_manufacturer_code = ANY(${MANUFACTURERS}::text[]), false)
       THEN 'manufacturer_code' END,
  CASE WHEN coalesce(vp.sipni_code, v.sipni_code) = ANY(${ACTIVE_VACCINES}::text[])
        AND NOT (coalesce(vp.sipni_code, v.sipni_code) || ':' || a.dose = ANY(${RNDS_PRIVATE_COMBINATIONS}::text[]))
       THEN 'dose_code' END,
  CASE WHEN r.context_sealed IS NULL AND s.context_sealed IS NULL THEN 'context' END,
  CASE WHEN act.last_error_code = 'RNDS-CONTEXTO' THEN 'leprosy_contact' END
], NULL)`;

/**
 * (ADR-0072) Em que pé está, na RNDS, o registro original que uma correção continua:
 * - `open`: aceito e nunca substituído. A correção sai como a retificação oficial dele;
 * - `busy`: o resultado dele (ou de outra retificação dele) ainda é incerto. A correção espera a resposta;
 * - `used`: outra retificação já foi aceita, e a RNDS aceita uma por registro. Uma pessoa decide;
 * - `gone`: não está neste ambiente, nunca chegou ou foi excluído. A correção é um registro novo, como outro qualquer.
 */
export type Correction = 'open' | 'busy' | 'used' | 'gone';
/** `row` é o apelido da linha da fila (`register`) da correção. Nulo quando ela não continua nenhum registro. */
export const correctionSql = (row: Sql, environment: string | null): Sql => {
  const here = (x: Sql) =>
    sql`(${environment}::text IS NULL OR ${x}.environment IS NULL OR ${x}.environment = ${environment})`;
  const review = (x: Sql) => sql`coalesce(${x}.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]), false)`;
  // Apelidos só daqui: `row` vem de outra consulta e não pode ser encoberto (o painel anterior chama a fila de `d`).
  const [original, other] = [sql`corr_orig`, sql`corr_other`];
  const others = sql`rnds_outbox corr_other
   WHERE corr_other.tenant_id = corr_orig.tenant_id AND corr_other.id <> ${row}.id AND ${here(other)}
     AND ((corr_other.kind = 'replace' AND corr_other.application_id = corr_orig.application_id)
       OR (corr_other.kind = 'register' AND corr_other.corrects_application_id = corr_orig.application_id
         AND corr_other.replaces_external_id IS NOT NULL))`;
  // A exclusão confirmada, buscada pela aplicação: um OR entre as duas faria o banco ler a fila inteira a cada correção.
  const excluded = (
    x: Sql,
  ) => sql`corr_gone.tenant_id = ${x}.tenant_id AND corr_gone.application_id = ${x}.application_id
    AND corr_gone.kind = 'cancel' AND corr_gone.status = 'confirmed'`;
  return sql`(CASE WHEN ${row}.corrects_application_id IS NOT NULL THEN (
    SELECT CASE
      WHEN NOT ${here(original)} OR corr_orig.status = 'skipped'
        OR (corr_orig.status IN ('pending', 'error') AND NOT ${review(original)}) THEN 'gone'
      WHEN EXISTS (SELECT 1 FROM rnds_outbox corr_gone WHERE ${excluded(original)})
        OR EXISTS (SELECT 1 FROM ${others} AND corr_other.status = 'confirmed'
                      AND EXISTS (SELECT 1 FROM rnds_outbox corr_gone WHERE ${excluded(other)})) THEN 'gone'
      WHEN EXISTS (SELECT 1 FROM ${others} AND corr_other.status = 'confirmed') THEN 'used'
      WHEN corr_orig.status <> 'confirmed' OR EXISTS (SELECT 1 FROM ${others}
             AND (corr_other.status = 'processing'
               OR (corr_other.status IN ('pending', 'error') AND ${review(other)}))) THEN 'busy'
      ELSE 'open' END
      FROM rnds_outbox corr_orig
     WHERE corr_orig.tenant_id = ${row}.tenant_id AND corr_orig.application_id = ${row}.corrects_application_id
       AND corr_orig.kind = 'register') END)`;
};

/**
 * Quando o prazo oficial começa a contar: na aplicação, ou, para o que muda um registro que a RNDS já tem (a retificação, a
 * exclusão e a correção), quando a mudança foi feita (`changedAt`). `act` é a linha da fila; `a`, a aplicação; `correction`,
 * o `correctionSql` do registro dela, para quem já o calculou.
 */
export const officialEventAtSql = (
  act: Sql,
  environment: string | null,
  changedAt: Sql,
  correction: Sql = correctionSql(act, environment),
): Sql => sql`(CASE
  WHEN ${act}.kind <> 'register' THEN ${changedAt}
  WHEN ${correction} IN ('open', 'busy') THEN ${act}.created_at
  ELSE a.applied_at END)`;

/**
 * Estornada e aplicada de novo, a mesma dose contratada tem outra aplicação. Enquanto a RNDS guarda (ou pode guardar) o
 * registro dela, o novo espera: senão a pessoa ficaria com a dose em dobro. Sai sozinho quando o anterior é excluído ou se
 * comprova que não chegou; mantido lá, ou registrado por outra via, só uma pessoa decide. O estornado antes do início do
 * envio (`starts`) também segura: o sistema anterior pode tê-lo registrado. O registro que uma retificação já substituiu
 * não segura mais nada: quem está na RNDS é a retificação. `a` é a aplicação nova.
 */
export const previousRecordSql = (environment: string | null, starts: Sql): Sql => sql`(
  SELECT b.id FROM vaccine_applications b
    JOIN rnds_outbox br ON br.tenant_id = b.tenant_id AND br.application_id = b.id AND br.kind = 'register'
   WHERE b.tenant_id = a.tenant_id AND b.entitlement_id = a.entitlement_id AND b.id <> a.id
     AND (${environment}::text IS NULL OR br.environment IS NULL OR br.environment = ${environment})
     AND (br.status IN ('confirmed', 'processing')
       OR (br.status = 'skipped' AND (br.decision = 'external'
         OR (br.corrects_application_id IS NULL AND b.applied_at < ${starts})))
       OR (br.status IN ('pending', 'error') AND br.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[])))
     AND NOT EXISTS (SELECT 1 FROM rnds_outbox bc
                      WHERE bc.tenant_id = b.tenant_id AND bc.application_id = b.id AND bc.kind = 'cancel'
                        AND bc.status = 'confirmed')
     AND NOT EXISTS (SELECT 1 FROM rnds_outbox bn
                      WHERE bn.tenant_id = b.tenant_id AND bn.corrects_application_id = b.id
                        AND bn.replaces_external_id IS NOT NULL AND bn.status = 'confirmed'
                        AND bn.environment = br.environment)
   ORDER BY b.applied_at DESC, b.id DESC LIMIT 1)`;

/** Uma linha por aplicação enviada: o registro (r), a retificação (s), a exclusão (c) e a que está em curso (act). */
const SOURCE = sql`vaccine_applications a
  JOIN rnds_outbox r ON r.tenant_id = a.tenant_id AND r.application_id = a.id AND r.kind = 'register'
  LEFT JOIN rnds_outbox s ON s.tenant_id = a.tenant_id AND s.application_id = a.id AND s.kind = 'replace'
  LEFT JOIN rnds_outbox c ON c.tenant_id = a.tenant_id AND c.application_id = a.id AND c.kind = 'cancel'
  JOIN rnds_outbox act ON act.tenant_id = a.tenant_id AND act.id = CASE
    WHEN c.id IS NOT NULL AND r.status = 'confirmed' THEN c.id
    WHEN s.id IS NOT NULL AND s.status <> 'skipped' THEN s.id
    ELSE r.id END
  JOIN units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
  JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_person_id
  JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
  JOIN vaccine_products vp ON vp.tenant_id = a.tenant_id AND vp.id = a.product_id
  LEFT JOIN professional_registries pr ON pr.tenant_id = a.tenant_id AND pr.user_id = a.applied_by`;

/** O que a lista mostra como falta de cadastro nesta aplicação. A fila compara com o que a impediu de sair. */
export async function missingInRegistry(tx: TenantTransactionClient, applicationId: string): Promise<RiaMissing[]> {
  const [row] = await tx.$queryRaw<{ missing: RiaMissing[] }[]>`
    SELECT ${MISSING} AS missing FROM ${SOURCE} WHERE a.id = ${applicationId}::uuid`;
  return row?.missing ?? [];
}

/**
 * A situação de cada aplicação numa expressão só: a contagem, o filtro e a linha usam a mesma, para os números sempre
 * baterem com a lista e com a base. `views` traz o canal de cada unidade já calculado.
 *
 * Os `OFFSET 0` separam os níveis: sem eles, o PostgreSQL copia cada busca (o registro anterior, a correção) para todo lugar
 * em que a situação e o prazo aparecem, e a lista de uma fila grande leva muitos segundos.
 */
export function officialRecordsSql(
  filter: OfficialRecordFilter,
  views: readonly RndsChannelView[],
  options: { readonly provider: string; readonly environment: string | null; readonly now: Date },
  matches: { readonly vaccines: readonly string[]; readonly users: readonly string[] },
): Sql {
  const { environment, now } = options;
  const ready = views.filter((v) => v.state === 'ready' || v.state === 'simulated').map((v) => v.unitId);
  // Na simulação não há "outra via": o corte só vale para a RNDS.
  const starts = options.provider === 'simulated' ? [] : views.filter((v) => v.settings?.sendsFrom);
  const terms = filter.search ? normalizePersonName(filter.search).split(' ').filter(Boolean) : [];
  const where: Sql[] = [
    sql`a.unit_id = ANY(${filter.unitIds}::uuid[])`,
    // Homologação e produção nunca se misturam: a linha de outro ambiente não aparece neste.
    sql`(${environment}::text IS NULL OR r.environment IS NULL OR r.environment = ${environment})`,
  ];
  if (filter.applicationId) where.push(sql`a.id = ${filter.applicationId}::uuid`);
  if (filter.unfinished) where.push(sql`act.status IN ('pending', 'processing', 'error')`);
  if (filter.vaccineId) where.push(sql`a.vaccine_id = ${filter.vaccineId}::uuid`);
  if (filter.vaccinatorId) where.push(sql`a.applied_by = ${filter.vaccinatorId}::uuid`);
  if (filter.from) where.push(sql`(a.applied_at AT TIME ZONE un.timezone)::date >= ${filter.from}::date`);
  if (filter.to) where.push(sql`(a.applied_at AT TIME ZONE un.timezone)::date <= ${filter.to}::date`);
  if (filter.search) {
    const person = terms.length
      ? joinSql(
          terms.map((t) => sql`strpos(p.search_name, ${t}) > 0`),
          ' AND ',
        )
      : sql`false`;
    where.push(sql`((${person}) OR a.vaccine_id = ANY(${matches.vaccines}::uuid[]) OR a.applied_by = ANY(${matches.users}::uuid[])
      OR strpos(upper(l.lot_number), upper(${filter.search})) > 0)`);
  }
  const review = sql`IN ('RNDS-CONFERIR', 'RNDS-SEM-ID', 'RNDS-REDE', 'provider_error')`;
  return sql`
    SELECT x.*,
           CASE WHEN ${lateSql(now)} THEN 0
                WHEN x.state = ANY(${inGroup('action')}::text[]) THEN 1
                WHEN ${soonSql(now)} THEN 2
                WHEN x.state = ANY(${inGroup('review')}::text[]) THEN 3
                WHEN x.state = ANY(${inGroup('processing')}::text[]) THEN 4
                WHEN x.state = ANY(${inGroup('confirmed')}::text[]) THEN 5
                ELSE 6 END AS bucket
      FROM (
        SELECT q.*,
               CASE WHEN q.state = ANY(${RUNNING}::text[])
                    THEN q.event_at + q.deadline_hours * interval '1 hour' END AS deadline_at
          FROM (
            SELECT m.*,
                   CASE
                     WHEN m.cancel_status = 'confirmed' THEN 'excluded'
                     WHEN m.cancel_status = 'skipped' AND m.cancel_decision IS NOT DISTINCT FROM 'keep' THEN 'kept'
                     WHEN m.cancel_status = 'skipped' THEN 'not_sent'
                     WHEN m.cancel_status IS NOT NULL AND m.register_status = 'confirmed' AND m.cancel_decision IS NULL
                       THEN 'exclusion_decision'
                     WHEN m.active_kind IN ('cancel', 'replace') AND m.active_status <> 'confirmed' THEN CASE
                       WHEN m.active_status = 'processing' THEN CASE m.active_kind WHEN 'cancel' THEN 'excluding' ELSE 'replacing' END
                       WHEN m.active_code = ${RNDS_DUPLICATE_CODE} THEN 'duplicate'
                       WHEN m.active_code ${review} THEN 'uncertain'
                       WHEN m.active_status = 'error' AND m.active_code = ${RNDS_EXHAUSTED_CODE} THEN 'exhausted'
                       WHEN m.active_status = 'error' AND cardinality(m.missing) > 0 THEN 'missing_data'
                       WHEN m.active_status = 'error' AND m.active_code NOT IN ('RNDS-FALTA', 'RNDS-CONTEXTO') THEN 'rejected'
                       WHEN m.active_kind = 'cancel' THEN 'excluding'
                       ELSE 'replacing' END
                     WHEN m.register_status = 'confirmed' AND m.corrected_by IS NOT NULL AND m.cancel_status IS NULL THEN 'corrected'
                     WHEN m.register_status = 'confirmed' THEN CASE m.environment
                       WHEN 'production' THEN 'confirmed' WHEN 'homologation' THEN 'homologated' ELSE 'simulated' END
                     WHEN m.register_status = 'skipped' THEN CASE
                       WHEN m.register_decision IS NOT DISTINCT FROM 'external' THEN 'external'
                       WHEN m.corrects_id IS NOT NULL AND m.reversed_at IS NULL THEN 'kept'
                       ELSE 'not_sent' END
                     WHEN m.register_status = 'processing' THEN CASE WHEN m.substitution THEN 'replacing' ELSE 'sending' END
                     WHEN m.active_code = ${RNDS_DUPLICATE_CODE} THEN 'duplicate'
                     WHEN m.active_code ${review} THEN 'uncertain'
                     WHEN m.previous_id IS NOT NULL AND (m.previous_there OR NOT m.before_start) THEN 'previous_record'
                     WHEN m.before_start THEN 'before_start'
                     WHEN cardinality(m.missing) > 0 THEN 'missing_data'
                     WHEN m.register_status = 'error' AND m.active_code = ${RNDS_EXHAUSTED_CODE} THEN 'exhausted'
                     WHEN m.register_status = 'error' AND m.active_code NOT IN ('RNDS-FALTA', 'RNDS-CONTEXTO') THEN 'rejected'
                     WHEN NOT (m.unit_id = ANY(${ready}::uuid[])) THEN 'waiting_channel'
                     WHEN m.correction IS NOT DISTINCT FROM 'open' THEN 'replacing'
                     WHEN m.register_status = 'pending' AND m.active_code IS NOT NULL THEN 'retrying'
                     ELSE 'queued' END AS state
              FROM (
                SELECT a.id AS application_id, a.unit_id, un.name AS unit_name, un.timezone, a.applied_at, a.created_at,
                       a.reversed_at, a.dose, a.route, a.site, p.id AS person_id,
                       coalesce(p.social_name, p.full_name) AS person_name, p.cpf_ciphertext, p.cns_ciphertext,
                       v.id AS vaccine_id, v.name AS vaccine_name, vp.id AS product_id, vp.manufacturer,
                       l.lot_number, l.expires_on AS lot_expires_on, u.id AS vaccinator_id, u.name AS vaccinator_name,
                       coalesce(s.context_sealed, r.context_sealed) IS NOT NULL AS has_context,
                       r.status AS register_status, r.decision AS register_decision,
                       c.status AS cancel_status, c.decision AS cancel_decision,
                       act.kind AS active_kind, act.id AS active_id, act.status AS active_status,
                       act.last_error_code AS active_code, act.last_error_message AS active_message,
                       act.next_attempt_at AS active_next, act.attempts, act.last_attempt_at, act.updated_at AS active_updated,
                       coalesce(act.environment, r.environment) AS environment,
                       coalesce(CASE WHEN s.status = 'confirmed' THEN s.external_id END, r.external_id) AS external_id,
                       act.deadline_hours,
                       ${officialEventAtSql(sql`act`, environment, sql`coalesce(act.decided_at, act.created_at)`, sql`doc.correction`)} AS event_at,
                       r.corrects_application_id AS corrects_id, doc.correction, r.replaces_external_id IS NOT NULL AS substitution,
                       a.rectifies_id, nx.id AS corrected_by,
                       coalesce(r.decision IS DISTINCT FROM 'release' AND a.applied_at < st.starts
                         AND doc.correction IS DISTINCT FROM 'open', false) AS before_start,
                       CASE WHEN r.status IN ('pending', 'error') AND r.decision IS DISTINCT FROM 'release'
                             AND doc.correction IS DISTINCT FROM 'open'
                            THEN ${previousRecordSql(environment, sql`st.starts`)} END AS previous_id,
                       -- Aplicada antes do início, quem a segura é o próprio início, e ela entra na marcação em lote. Só o
                       -- anterior que está (ou pode estar) na RNDS, ou que alguém marcou por outra via, pede olhar uma a uma.
                       CASE WHEN r.status IN ('pending', 'error') AND a.applied_at < st.starts
                            THEN ${previousRecordSql(environment, sql`NULL::timestamptz`)} IS NOT NULL ELSE false END AS previous_there,
                       -- Só o que ainda pode sair precisa da conferência do cadastro.
                       CASE WHEN act.status IN ('pending', 'error') THEN ${MISSING} ELSE '{}' END AS missing
                  FROM ${SOURCE}
                  JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
                  JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.applied_by
                  LEFT JOIN vaccine_applications nx ON nx.tenant_id = a.tenant_id AND nx.rectifies_id = a.id
                  CROSS JOIN LATERAL (SELECT ${correctionSql(sql`r`, environment)} AS correction OFFSET 0) doc
                  LEFT JOIN unnest(${starts.map((v) => v.unitId)}::uuid[], ${starts.map((v) => v.settings!.sendsFrom!)}::timestamptz[])
                    AS st(unit_id, starts) ON st.unit_id = a.unit_id
                 WHERE ${joinSql(where, ' AND ')}
                OFFSET 0
              ) m
            OFFSET 0
          ) q
      ) x`;
}

/** Vacinas e profissionais cujo nome bate com a busca. As duas listas são pequenas (catálogo e equipe da rede). */
export async function searchMatches(
  tx: TenantTransactionClient,
  search: string | undefined,
): Promise<{ vaccines: string[]; users: string[] }> {
  const terms = search ? normalizePersonName(search).split(' ').filter(Boolean) : [];
  if (terms.length === 0) return { vaccines: [], users: [] };
  const hit = (rows: { id: string; name: string }[]) =>
    rows.filter((r) => terms.every((t) => normalizePersonName(r.name).includes(t))).map((r) => r.id);
  const select = { id: true, name: true } as const;
  return { vaccines: hit(await tx.vaccine.findMany({ select })), users: hit(await tx.user.findMany({ select })) };
}
