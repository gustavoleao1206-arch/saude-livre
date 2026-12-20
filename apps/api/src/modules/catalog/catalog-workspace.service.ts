import { Injectable } from '@nestjs/common';
import {
  activeProducts,
  type AuditAction,
  type AuditEntityType,
  type CatalogAlias,
  type CatalogAliasKind,
  catalogAvailability,
  catalogBlockedBy,
  type CatalogClinical,
  type CatalogCommercial,
  type CatalogCompare,
  type CatalogCompareQueryParsed,
  type CatalogContextQueryParsed,
  catalogElsewhere,
  type CatalogFacts,
  type CatalogHistoryPage,
  type CatalogHit,
  type CatalogImageRights,
  type CatalogIndicators,
  catalogIndicators,
  type CatalogIndicatorsQueryParsed,
  catalogIntegrationIssues,
  type CatalogIntegrations,
  type CatalogListQueryParsed,
  catalogManufacturers,
  type CatalogPosition,
  catalogPrice,
  type CatalogProductCard,
  type CatalogProductPage,
  catalogProductRow,
  type CatalogSimilar,
  type CatalogSimilarQueryParsed,
  type CatalogStock,
  type CatalogVaccineDetail,
  type CatalogVaccineFact,
  type CatalogVaccinePage,
  catalogVaccineRow,
  compareCatalogPositions,
  type CursorQueryParsed,
  effectiveCatalogOrder,
  expiryBandOf,
  listCatalogProducts,
  listCatalogVaccines,
  moneyToCents,
  type OfficialRecordStatus,
  RNDS_MANUFACTURERS,
  rndsImmunobiological,
  similarCatalogRecords,
  ticksToUnitPrice,
} from '@sl/contracts';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { MASK } from '../../core/audit/masking.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import {
  CursorCodec,
  decodeAuditCursor,
  encodeCursor,
  invalidCursor,
  type NameCursorList,
  pageFrom,
} from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { CURRENT_COST_SQL } from '../stock/stock-costs.js';
import { dateOrNull, daysBetween, stampOf, todayIn, userNames } from '../stock/stock-views.js';
import {
  CatalogFactsService,
  type CatalogLotFact,
  type CatalogScope,
  catalogScope,
  productImageUrl,
} from './catalog-facts.service.js';
import { readSheets } from './catalog-sheets.js';
import { PRODUCT_SELECT, toProduct, toVaccine, VACCINE_SELECT } from './catalog.service.js';

const NO_DOSES = { physical: 0, reserved: 0, blocked: 0, expired: 0, available: 0 };
type Doses = typeof NO_DOSES;
const sumDoses = (lots: readonly Doses[]): Doses =>
  lots.reduce(
    (a, b) => ({
      physical: a.physical + b.physical,
      reserved: a.reserved + b.reserved,
      blocked: a.blocked + b.blocked,
      expired: a.expired + b.expired,
      available: a.available + b.available,
    }),
    NO_DOSES,
  );
const sipniOf = (code: string | null) => (code ? { code, name: rndsImmunobiological(code)?.name ?? null } : null);
const manufacturerOf = (code: string | null) =>
  code ? { code, name: RNDS_MANUFACTURERS.find((m) => m.code === code)?.name ?? null } : null;

/** Margem bruta sobre o preço, em %, com uma casa: a mesma conta da Central do estoque. */
export function grossMarginPercent(amount: string | null, averageTicks: bigint | null): number | null {
  const price = amount === null ? 0n : moneyToCents(amount);
  if (price <= 0n || averageTicks === null) return null;
  return Math.round(Number(((price * 100n - averageTicks) * 10_000n) / (price * 100n)) / 10) / 10;
}

/**
 * As leituras da tela do catálogo (ADR-0060). A API monta a resposta de cada modo: custo, margem, pendência, auditoria
 * e rascunho clínico nunca saem para quem não pode, seja qual for o botão da tela. Nada aqui grava, reserva, movimenta
 * estoque ou envia ao DataSUS.
 */
@Injectable()
export class CatalogWorkspaceService {
  constructor(
    private readonly db: TenantDb,
    private readonly reads: CatalogFactsService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- lista e indicadores

  private async page<T>(
    auth: RequestAuth,
    query: CatalogListQueryParsed,
    list: NameCursorList,
    hitsOf: (facts: CatalogFacts) => CatalogHit<T>[],
  ) {
    const facts = await this.reads.facts(auth, catalogScope(auth, query.unitId, query.mode), query);
    const blockedBy = catalogBlockedBy(facts, query);
    const extras = { sources: facts.sources, blockedBy, manufacturers: catalogManufacturers(facts) };
    if (blockedBy.length) return { facts, hits: [], nextCursor: null, total: null, ...extras };
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const order = effectiveCatalogOrder(facts, query);
    const after = query.cursor ? this.position(list, owner, query.cursor) : null;
    // A ordem mudou (ou a fonte dela caiu) entre as páginas: continuar repetiria ou pularia itens.
    if (after && after.order !== order) throw invalidCursor();
    const all = hitsOf(facts);
    const rest = after ? all.filter((h) => compareCatalogPositions(h.position, after) > 0) : all;
    const page = pageFrom(rest.slice(0, query.limit + 1), query.limit, ({ position }) =>
      this.cursors.encodeName(list, owner, {
        name: JSON.stringify([position.order, position.primary, position.name]),
        id: position.id,
      }),
    );
    return { facts, hits: page.items, nextCursor: page.nextCursor, total: all.length, ...extras };
  }

  private position(list: NameCursorList, owner: { tenantId: string; userId: string }, cursor: string): CatalogPosition {
    const { name, id } = this.cursors.decodeName(list, owner, cursor);
    const [order, primary, key] = JSON.parse(name) as [CatalogPosition['order'], number | null, string];
    return { order, primary, name: key, id };
  }

  async vaccines(auth: RequestAuth, query: CatalogListQueryParsed): Promise<CatalogVaccinePage> {
    const { facts, hits, ...page } = await this.page(auth, query, 'catalog_vaccines', (f) =>
      listCatalogVaccines(f, query),
    );
    return { items: hits.map((h) => catalogVaccineRow(facts, h.item, h.match)), ...page };
  }

  async products(auth: RequestAuth, query: CatalogListQueryParsed): Promise<CatalogProductPage> {
    const { facts, hits, ...page } = await this.page(auth, query, 'catalog_products', (f) =>
      listCatalogProducts(f, query),
    );
    return { items: hits.map((h) => catalogProductRow(facts, h.item, h.match)), ...page };
  }

  async indicators(auth: RequestAuth, query: CatalogIndicatorsQueryParsed): Promise<CatalogIndicators> {
    const facts = await this.reads.facts(auth, catalogScope(auth, query.unitId, 'management'), query);
    return catalogIndicators(facts, query.status, this.clock.now().toISOString());
  }

  async similar(query: CatalogSimilarQueryParsed): Promise<CatalogSimilar> {
    return { items: similarCatalogRecords(await this.reads.readAllVaccines(), query) };
  }

  // ---------------------------------------------------------------- ficha: geral

  /** A vacina no modo da consulta. Desativada, no Atendimento, responde como inexistente. */
  private async one(auth: RequestAuth, scope: CatalogScope, id: string) {
    const facts = await this.reads.facts(auth, scope, { vaccineIds: [id] });
    const vaccine = facts.vaccines[0];
    if (!vaccine) throw new ProblemException('resource.not_found');
    return { facts, vaccine };
  }

  private async exists(scope: CatalogScope, id: string): Promise<CatalogVaccineFact> {
    const [vaccine] = await this.reads.readVaccines(scope, [id]);
    if (!vaccine) throw new ProblemException('resource.not_found');
    return vaccine;
  }

  private async cards(facts: CatalogFacts, vaccines: readonly CatalogVaccineFact[]): Promise<CatalogProductCard[]> {
    const management = facts.mode === 'management';
    const shown = vaccines.flatMap((v) => (management ? [...v.products] : activeProducts(v)));
    const byId = new Map(shown.map((p) => [p.id, p]));
    const rows = await this.db.run(async (tx) => {
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: [...byId.keys()] } },
        orderBy: [{ status: 'asc' }, { tradeName: 'asc' }, { id: 'asc' }],
        select: {
          ...PRODUCT_SELECT,
          image: { select: { sha256: true, rights: true, updatedAt: true, updatedBy: true } },
          leaflet: true,
        },
      });
      const names = await userNames(
        tx,
        products.flatMap((p) => [p.image?.updatedBy, p.leaflet?.verifiedBy]),
      );
      return { products, names };
    });
    return rows.products.map((p) => {
      const fact = byId.get(p.id)!;
      const record = toProduct(p);
      return {
        id: p.id,
        tradeName: p.tradeName,
        manufacturer: p.manufacturer,
        anvisaRegistration: p.anvisaRegistration,
        gtin: p.gtin,
        dosesPerVial: p.dosesPerVial,
        vialsPerPack: p.vialsPerPack,
        openVialHours: p.openVialHours,
        storageMinC: record.storageMinC,
        storageMaxC: record.storageMaxC,
        status: record.status,
        image: p.image && {
          url: productImageUrl(p.id, p.image.sha256),
          rights: p.image.rights as CatalogImageRights,
          updated: stampOf(rows.names, p.image.updatedAt, p.image.updatedBy)!,
        },
        leaflet: p.leaflet && {
          url: p.leaflet.url,
          edition: p.leaflet.edition,
          documentDate: dateOrNull(p.leaflet.documentDate),
          verified: stampOf(rows.names, p.leaflet.verifiedAt, p.leaflet.verifiedBy)!,
        },
        availability: catalogAvailability(facts, [fact]),
        elsewhere: catalogElsewhere(facts, [fact]),
        record: management ? record : null,
      };
    });
  }

  async detail(auth: RequestAuth, id: string, query: CatalogContextQueryParsed): Promise<CatalogVaccineDetail> {
    const scope = catalogScope(auth, query.unitId, query.mode);
    const { facts, vaccine } = await this.one(auth, scope, id);
    const products = await this.cards(facts, [vaccine]);
    const { record, aliases } = await this.db.run(async (tx) => {
      const rows = await tx.vaccineAlias.findMany({ where: { vaccineId: id }, orderBy: { aliasKey: 'asc' } });
      const names = await userNames(
        tx,
        rows.map((a) => a.createdBy),
      );
      return {
        record:
          scope.mode === 'management'
            ? toVaccine(await tx.vaccine.findUniqueOrThrow({ where: { id }, select: VACCINE_SELECT }))
            : null,
        aliases: rows.map((a): CatalogAlias => ({
          alias: a.alias,
          kind: a.kind as CatalogAliasKind,
          created: scope.mode === 'management' ? stampOf(names, a.createdAt, a.createdBy) : null,
        })),
      };
    });
    return {
      unitId: scope.unit.id,
      unitName: scope.unit.name,
      mode: scope.mode,
      sources: facts.sources,
      row: catalogVaccineRow(facts, vaccine),
      cardGroup: vaccine.cardGroup,
      aliases,
      products,
      record,
    };
  }

  // ---------------------------------------------------------------- ficha: estoque

  async stock(auth: RequestAuth, id: string, query: CatalogContextQueryParsed): Promise<CatalogStock> {
    const scope = catalogScope(auth, query.unitId, query.mode);
    const vaccine = await this.exists(scope, id);
    const now = this.clock.now();
    const [lots, pending] = [
      await this.reads.readLots(scope.stockUnits, [id]),
      await this.reads.readPending(scope.stockUnits.map((u) => u.id)),
    ];
    return {
      units: scope.stockUnits.map((unit) => {
        const here = lots.filter((l) => l.unitId === unit.id);
        const today = todayIn(unit.timezone, now);
        const withLots = scope.lotUnitIds.includes(unit.id);
        // A apresentação desativada só aparece onde ainda tem saldo, ou na Gestão.
        const products = vaccine.products.filter(
          (p) => p.status === 'active' || scope.mode === 'management' || here.some((l) => l.productId === p.id),
        );
        return {
          unitId: unit.id,
          unitName: unit.name,
          pendingDoses: pending.get(unit.id)?.get(id) ?? 0,
          ...sumDoses(here),
          products: products.map((p) => {
            const own = here.filter((l) => l.productId === p.id);
            return {
              productId: p.id,
              tradeName: p.tradeName,
              manufacturer: p.manufacturer,
              status: p.status,
              dosesPerVial: p.dosesPerVial,
              ...sumDoses(own),
              lots: withLots ? own.map((lot) => this.lotView(lot, today)) : null,
            };
          }),
        };
      }),
      checkedAt: now.toISOString(),
    };
  }

  private lotView({ unitId: _unitId, productId: _productId, ...lot }: CatalogLotFact, today: string) {
    return { ...lot, band: expiryBandOf(daysBetween(today, lot.expiresOn)) };
  }

  // ---------------------------------------------------------------- ficha: comercial

  async commercial(auth: RequestAuth, id: string, query: CatalogContextQueryParsed): Promise<CatalogCommercial> {
    const scope = catalogScope(auth, query.unitId, query.mode);
    await this.exists(scope, id);
    const { priceUnits, costUnitIds, unit } = scope;
    const prices = await this.reads.readPrices(
      priceUnits.map((u) => u.id),
      [id],
    );
    // Cada parte é uma fonte: a que falha volta nula e o preço segue na tela.
    const costs = await this.reads.source('custos', costUnitIds.length > 0, null, () => this.costs(costUnitIds, id));
    const packages = await this.reads.source('pacotes', hasAt(auth.grants, unit.id, 'packages.read'), null, () =>
      this.packages(id),
    );
    // A empresa e o preço combinado com ela são negociação: só na Gestão.
    const contractUnits =
      scope.mode === 'management' ? auth.units.filter((u) => hasAt(auth.grants, u.id, 'companies.read')) : [];
    const contracts = await this.reads.source('contratos', contractUnits.length > 0, null, () =>
      this.contracts(contractUnits, id),
    );
    return {
      prices: priceUnits.map((u) => {
        const at = prices.get(u.id)!;
        const current = at.current.get(id);
        const cost = costs.value?.get(u.id);
        return {
          unitId: u.id,
          unitName: u.name,
          price: catalogPrice('ok', current),
          olderThanNetwork: current?.olderThanNetwork ?? false,
          scheduled: at.scheduled.map(({ amount, source, validFrom }) => ({ amount, source, validFrom })),
          // Custo zero (bonificação) é custo conhecido; nulo é que não se sabe.
          cost:
            costs.value && costUnitIds.includes(u.id)
              ? {
                  perDose: cost && cost.ticks !== null ? ticksToUnitPrice(cost.ticks) : null,
                  uncostedDoses: cost?.uncosted ?? 0,
                  grossMarginPercent: grossMarginPercent(current?.amount ?? null, cost?.ticks ?? null),
                }
              : null,
        };
      }),
      sources: { costs: costs.state, packages: packages.state, contracts: contracts.state },
      packages: packages.value,
      contracts: contracts.value,
    };
  }

  /** Os contratos em vigor nas unidades, com preço para a vacina. */
  private async contracts(
    units: RequestAuth['units'],
    vaccineId: string,
  ): Promise<NonNullable<CatalogCommercial['contracts']>> {
    const unitNames = new Map(units.map((u) => [u.id, u.name]));
    return (await this.reads.readContracts(units, { vaccineId }))
      .filter((c) => c.prices.has(vaccineId))
      .map((c) => ({
        id: c.id,
        number: c.number,
        companyName: c.companyName,
        unitName: unitNames.get(c.unitId)!,
        amount: c.prices.get(vaccineId)!,
        endsOn: c.endsOn,
      }));
  }

  /** O custo médio da vacina no saldo de cada unidade (a média é a do CNPJ, ADR-0053) e as doses sem custo. */
  private costs(unitIds: readonly string[], vaccineId: string) {
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<{ unitId: string; average: string | null; uncosted: number }[]>`
        SELECT c.unit_id::text AS "unitId", sum(c.uncosted)::int AS uncosted,
               (sum(c.costed * c.per_dose) / NULLIF(sum(c.costed) FILTER (WHERE c.per_dose IS NOT NULL), 0))::numeric(14, 4)::text
                 AS average
          FROM (${CURRENT_COST_SQL}) c
          JOIN stock_lots l ON l.id = c.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE p.vaccine_id = ${vaccineId}::uuid AND c.unit_id = ANY (${[...unitIds]}::uuid[])
         GROUP BY c.unit_id`;
      return new Map(
        rows.map((r) => [
          r.unitId,
          { ticks: r.average === null ? null : BigInt(r.average.replace('.', '')), uncosted: r.uncosted },
        ]),
      );
    });
  }

  /** Os pacotes ativos que têm a vacina na versão atual. */
  private packages(vaccineId: string) {
    return this.db.run(
      (tx) => tx.$queryRaw<{ id: string; name: string; doses: number }[]>`
        SELECT p.id::text, p.name, i.doses
          FROM vaccine_packages p
          JOIN LATERAL (SELECT v.id FROM vaccine_package_versions v
                         WHERE v.tenant_id = p.tenant_id AND v.package_id = p.id
                         ORDER BY v.number DESC LIMIT 1) atual ON true
          JOIN vaccine_package_items i ON i.tenant_id = p.tenant_id AND i.version_id = atual.id
         WHERE p.status = 'active' AND i.vaccine_id = ${vaccineId}::uuid
         ORDER BY p.name_key, p.id`,
    );
  }

  // ---------------------------------------------------------------- ficha: integrações

  async integrations(auth: RequestAuth, id: string, unitId: string): Promise<CatalogIntegrations> {
    const scope = catalogScope(auth, unitId, 'management');
    const { facts, vaccine } = await this.one(auth, scope, id);
    const summary = await this.reads.source('envios da vacina', scope.deliveryUnitIds.length > 0, null, () =>
      this.deliveries(scope.deliveryUnitIds, id),
    );
    const failed = facts.sources.deliveries === 'ok' ? facts.failedDeliveries : null;
    return {
      sipni: sipniOf(vaccine.sipniCode),
      cardGroup: vaccine.cardGroup,
      alsoCovers: [...vaccine.alsoCovers],
      products: [...vaccine.products]
        .sort((a, b) => a.status.localeCompare(b.status) || a.tradeName.localeCompare(b.tradeName))
        .map((p) => {
          const own = sipniOf(p.sipniCode);
          const inherited = sipniOf(vaccine.sipniCode);
          return {
            id: p.id,
            tradeName: p.tradeName,
            status: p.status,
            sipni: own ? { ...own, inherited: false } : inherited ? { ...inherited, inherited: true } : null,
            manufacturer: manufacturerOf(p.rndsManufacturerCode),
          };
        }),
      issues: catalogIntegrationIssues(vaccine, failed),
      deliveries: summary.value,
      sources: {
        ...facts.sources,
        deliveries: summary.state === 'ok' ? facts.sources.deliveries : summary.state,
      },
    };
  }

  private deliveries(unitIds: readonly string[], vaccineId: string): Promise<CatalogIntegrations['deliveries']> {
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          status: OfficialRecordStatus;
          total: number;
          confirmed: Date | null;
          failed: Date | null;
          code: string | null;
        }[]
      >`
        SELECT o.status, count(*)::int AS total, max(o.confirmed_at) AS confirmed, max(o.updated_at) AS failed,
               (array_agg(o.last_error_code ORDER BY o.updated_at DESC, o.id DESC))[1] AS code
          FROM rnds_outbox o
          JOIN vaccine_applications a ON a.tenant_id = o.tenant_id AND a.id = o.application_id
         WHERE a.vaccine_id = ${vaccineId}::uuid AND o.unit_id = ANY (${[...unitIds]}::uuid[])
         GROUP BY o.status`;
      const of = (status: OfficialRecordStatus) => rows.find((r) => r.status === status);
      const total = (status: OfficialRecordStatus) => of(status)?.total ?? 0;
      const error = of('error');
      return {
        counts: {
          pending: total('pending'),
          processing: total('processing'),
          confirmed: total('confirmed'),
          error: total('error'),
          skipped: total('skipped'),
        },
        lastConfirmedAt: of('confirmed')?.confirmed?.toISOString() ?? null,
        lastError: error?.failed ? { at: error.failed.toISOString(), code: error.code } : null,
      };
    });
  }

  // ---------------------------------------------------------------- ficha: clínica

  async clinical(auth: RequestAuth, id: string, query: CatalogContextQueryParsed): Promise<CatalogClinical> {
    const scope = catalogScope(auth, query.unitId, query.mode);
    const vaccine = await this.exists(scope, id);
    const codes = networkPermissions(auth.grants);
    const editor =
      scope.mode === 'management' &&
      (codes.includes('stock.catalog.manage') || codes.includes('stock.clinical.publish'));
    const sheets = await this.db.run((tx) =>
      readSheets(tx, { vaccineId: id, ...(editor ? {} : { status: 'published' as const }) }),
    );
    const active = new Set(activeProducts(vaccine).map((p) => p.id));
    return {
      published: sheets.filter(
        (s) =>
          s.status === 'published' && (scope.mode === 'management' || s.productId === null || active.has(s.productId)),
      ),
      open: editor ? sheets.filter((s) => s.status === 'draft' || s.status === 'in_review') : null,
      previous: editor ? sheets.filter((s) => s.status === 'superseded') : null,
    };
  }

  // ---------------------------------------------------------------- ficha: histórico

  /**
   * A auditoria da vacina, das apresentações, das fichas clínicas e dos preços dela. Os eventos de preço só entram para
   * quem vê o preço daquela unidade. Os valores saem como foram gravados: já mascarados pela lista da ação.
   */
  async history(auth: RequestAuth, id: string, query: CursorQueryParsed): Promise<CatalogHistoryPage> {
    const after = query.cursor ? decodeAuditCursor(query.cursor) : null;
    const priceUnits = auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'sales.read') || hasAt(auth.grants, u.id, 'stock.costs.read'))
      .map((u) => u.id);
    return this.db.run(async (tx) => {
      const vaccine = await tx.vaccine.findUnique({ where: { id }, select: { id: true } });
      if (!vaccine) throw new ProblemException('resource.not_found');
      const rows = await tx.$queryRaw<
        {
          id: string;
          occurred_at: Date;
          cursor_at: string;
          action: string;
          entity_type: string;
          entity_label: string | null;
          actor_name: string | null;
          unit_name: string | null;
          changes: unknown;
        }[]
      >`
        WITH alvo AS (
          SELECT 'vaccine'::text AS entity_type, ${id}::text AS entity_id
          UNION ALL SELECT 'vaccine_product', p.id::text FROM vaccine_products p WHERE p.vaccine_id = ${id}::uuid
          UNION ALL SELECT 'vaccine_sheet', s.id::text FROM vaccine_clinical_sheets s WHERE s.vaccine_id = ${id}::uuid
          UNION ALL SELECT 'sale_price', sp.id::text FROM sale_prices sp
                     WHERE sp.vaccine_id = ${id}::uuid AND sp.item_kind = 'vaccine'
                       AND (sp.unit_id = ANY (${priceUnits}::uuid[]) OR (sp.unit_id IS NULL AND ${priceUnits.length > 0})))
        SELECT e.id, e.occurred_at,
               to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
               e.action, e.entity_type, e.entity_label, u.name AS actor_name, e.unit_name, e.changes
          FROM alvo
          JOIN audit_events e ON e.tenant_id = ${auth.session.tenantId}::uuid AND e.entity_type = alvo.entity_type
                             AND e.entity_id = alvo.entity_id
          LEFT JOIN users u ON u.tenant_id = e.tenant_id AND u.id = e.actor_user_id
         WHERE e.outcome = 'success'
           AND (${after?.occurredAt ?? null}::timestamptz IS NULL
                OR (e.occurred_at, e.id) < (${after?.occurredAt ?? null}::timestamptz, ${after?.id ?? null}::uuid))
         ORDER BY e.occurred_at DESC, e.id DESC
         LIMIT ${query.limit + 1}`;
      const page = pageFrom(rows, query.limit, (last) => encodeCursor('audit', [last.cursor_at, last.id]));
      return {
        items: page.items.map((row) => ({
          id: row.id,
          occurredAt: row.occurred_at.toISOString(),
          action: row.action as AuditAction,
          entityType: row.entity_type as AuditEntityType,
          entityLabel: row.entity_label,
          actorName: row.actor_name,
          unitName: row.unit_name,
          changes: historyChanges(row.changes),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  // ---------------------------------------------------------------- comparação

  /** Lado a lado, só com o que se mostra ao cliente: sem custo, margem ou pendência, para qualquer perfil. */
  async compare(auth: RequestAuth, query: CatalogCompareQueryParsed): Promise<CatalogCompare> {
    const scope = catalogScope(auth, query.unitId, 'attendance');
    const productIds = query.products ?? [];
    const owners = productIds.length
      ? await this.db.run((tx) =>
          tx.vaccineProduct.findMany({ where: { id: { in: productIds } }, select: { vaccineId: true } }),
        )
      : [];
    const vaccineIds = [...new Set([...(query.vaccines ?? []), ...owners.map((p) => p.vaccineId)])];
    const facts = await this.reads.facts(auth, scope, { vaccineIds });
    const prices = await this.reads.source(
      'preços da comparação',
      scope.priceUnits.length > 0,
      new Map() as Awaited<ReturnType<CatalogFactsService['readPrices']>>,
      () =>
        this.reads.readPrices(
          scope.priceUnits.map((u) => u.id),
          vaccineIds,
        ),
    );
    const cards = await this.cards(facts, facts.vaccines);
    const sheets = await this.db.run((tx) =>
      readSheets(tx, { vaccineId: { in: facts.vaccines.map((v) => v.id) }, status: 'published' }),
    );
    const column = (vaccine: CatalogVaccineFact, productId: string | null): CatalogCompare['columns'][number] => {
      const card = productId === null ? null : cards.find((c) => c.id === productId)!;
      const products = productId === null ? vaccine.products : vaccine.products.filter((p) => p.id === productId);
      const own = sheets.filter((s) => s.vaccineId === vaccine.id);
      return {
        key: productId ?? vaccine.id,
        vaccine: {
          id: vaccine.id,
          name: vaccine.name,
          abbreviation: vaccine.abbreviation,
          route: vaccine.route,
          immunizerType: vaccine.immunizerType,
          status: vaccine.status,
        },
        product: card && withoutRecord(card),
        clinical: own.find((s) => s.productId === productId) ?? own.find((s) => s.productId === null) ?? null,
        units: scope.stockUnits.map((u) => ({
          unitId: u.id,
          unitName: u.name,
          availability: catalogAvailability(facts, products, null, u.id),
          price: prices.value.has(u.id)
            ? catalogPrice('ok', prices.value.get(u.id)!.current.get(vaccine.id))
            : catalogPrice(prices.state === 'unavailable' ? 'unavailable' : 'restricted', undefined),
        })),
      };
    };
    const columns = [
      ...productIds.flatMap((id) => {
        const vaccine = facts.vaccines.find((v) => activeProducts(v).some((p) => p.id === id));
        return vaccine ? [column(vaccine, id)] : [];
      }),
      ...(query.vaccines ?? []).flatMap((id) => {
        const vaccine = facts.vaccines.find((v) => v.id === id);
        return vaccine ? [column(vaccine, null)] : [];
      }),
    ];
    return {
      unitId: scope.unit.id,
      sources: facts.sources,
      columns,
      missing: productIds.length + (query.vaccines?.length ?? 0) - columns.length,
      checkedAt: this.clock.now().toISOString(),
    };
  }
}

const withoutRecord = ({ record: _record, ...card }: CatalogProductCard) => card;

type HistoryValue = CatalogHistoryPage['items'][number]['changes'][number]['before'];
const historyValue = (value: unknown): HistoryValue => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
};
/** `{ before, after }` vira uma linha por campo; os outros formatos, só o valor gravado. O que foi ocultado não sai. */
function historyChanges(changes: unknown): CatalogHistoryPage['items'][number]['changes'] {
  if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) return [];
  const { before, after, ...flat } = changes as Record<string, unknown>;
  const asRecord = (v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const [old, now] = [asRecord(before), { ...flat, ...asRecord(after) }];
  return [...new Set([...Object.keys(old), ...Object.keys(now)])]
    .filter((field) => old[field] !== MASK && now[field] !== MASK)
    .map((field) => ({ field, before: historyValue(old[field]), after: historyValue(now[field]) }));
}
