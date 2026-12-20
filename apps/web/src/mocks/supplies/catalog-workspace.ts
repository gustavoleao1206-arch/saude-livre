// API fictícia do catálogo de vacinas (ADR-0060): junta a massa sintética do catálogo, do estoque, dos preços e dos
// pacotes e aplica as MESMAS regras da API (`catalog-rules` de @sl/contracts). Só para testes e E2E com mocks.
import * as C from "@sl/contracts";
import type { CatalogWorkspaceData } from "@/features/catalog/workspace/data";
import { getCommerceStore } from "@/mocks/commerce/store";
import { balances, getStockState, hasAt, pendingByVaccine, recallFor, stamp } from "./stock-state";
import { authorize, fail, getSuppliesStore, noChanges, now, paginate, parse, today, touch, version } from "./store";

export interface CatalogState {
  aliases: Record<string, C.CatalogAlias[]>;
  images: Record<string, C.CatalogImage>;
  leaflets: Record<string, C.CatalogLeaflet>;
  sheets: C.CatalogClinicalSheet[];
  history: (C.CatalogHistoryEntry & { vaccineId: string })[];
}
type CommercialPart = keyof C.CatalogCommercial["sources"];
/** Fontes que falham e o registro profissional de quem publica, trocados pelos testes. */
export const catalogMockControls = {
  failing: [] as C.CatalogSource[],
  /** As partes da aba Comercial que falham. */
  failingParts: [] as CommercialPart[],
  registry: { council: "COREN", number: "123456", uf: "AL" } as C.ProfessionalRegistry | null,
  latencyMs: 0,
};
export const resetCatalogMockControls = () => {
  catalogMockControls.failing = [];
  catalogMockControls.failingParts = [];
  catalogMockControls.registry = { council: "COREN", number: "123456", uf: "AL" };
  catalogMockControls.latencyMs = 0;
};

export function catalogState(session: C.SessionContext): CatalogState {
  const db = getSuppliesStore(session);
  return (db.catalog ??= { aliases: {}, images: {}, leaflets: {}, sheets: [], history: [] });
}
/** Uma linha do histórico, como a auditoria da API. */
export function logCatalog(
  session: C.SessionContext,
  vaccineId: string,
  entry: Pick<C.CatalogHistoryEntry, "action" | "entityType" | "entityLabel"> &
    Partial<Pick<C.CatalogHistoryEntry, "changes">>,
) {
  catalogState(session).history.unshift({
    id: crypto.randomUUID(),
    occurredAt: now(),
    actorName: session.user.name,
    unitName: null,
    changes: [],
    vaccineId,
    ...entry,
  });
}

const aliasText = (a: Pick<C.CatalogAlias, "alias" | "kind">) =>
  `${a.alias} (${C.CATALOG_ALIAS_KIND_LABELS[a.kind].toLowerCase()})`;

export function createCatalogWorkspaceMock(session: C.SessionContext): CatalogWorkspaceData {
  const db = getSuppliesStore(session);
  const state = () => catalogState(session);
  const wait = () => new Promise((resolve) => setTimeout(resolve, catalogMockControls.latencyMs));
  const anyAt = (unitId: string, ...codes: C.PermissionCode[]) => codes.some((code) => hasAt(session, unitId, code));

  function scopeOf(unitId: string, mode: C.CatalogMode) {
    const unit = session.units.find((u) => u.id === unitId);
    if (!unit || !anyAt(unitId, "stock.read", "sales.read")) return fail("validation_failed", "unitId");
    if (mode === "management" && !hasAt(session, unitId, "stock.read")) fail("access.forbidden");
    const first = (units: C.SessionContext["units"]) =>
      [...units].sort((a, b) => Number(b.id === unitId) - Number(a.id === unitId) || a.name.localeCompare(b.name));
    return {
      unit,
      mode,
      stockUnits: first(session.units.filter((u) => anyAt(u.id, "stock.read", "sales.read"))),
      priceUnits: first(session.units.filter((u) => anyAt(u.id, "sales.read", "stock.costs.read"))),
    };
  }
  type Scope = ReturnType<typeof scopeOf>;
  const read = async (unitId: string, mode: C.CatalogMode = "attendance") => {
    await wait();
    return scopeOf(unitId, mode);
  };
  const manage = () => authorize(session, "stock.catalog.manage", true);
  const publisher = () => authorize(session, "stock.clinical.publish", true);

  const priceRows = (vaccineId: string) =>
    getCommerceStore(session)
      .prices.filter((p) => !p.cancelled && p.itemKind === "vaccine" && p.itemId === vaccineId)
      .sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  function priceAt(unitId: string, vaccineId: string) {
    const rows = priceRows(vaccineId).filter((p) => p.unitId === unitId || p.unitId === null);
    const current = rows.filter((p) => p.validFrom <= now());
    const local = current.find((p) => p.unitId === unitId);
    const network = current.find((p) => p.unitId === null);
    const found = local ?? network;
    return {
      price: found && {
        amount: found.price,
        source: local ? ("unit" as const) : ("network" as const),
        validFrom: found.validFrom,
      },
      olderThanNetwork: !!local && !!network && local.validFrom < network.validFrom,
      scheduled: rows
        .filter((p) => p.validFrom > now())
        .reverse()
        .map((p) => ({
          amount: p.price,
          source: p.unitId ? ("unit" as const) : ("network" as const),
          validFrom: p.validFrom,
        })),
    };
  }
  const lotsAt = (unitId: string) =>
    balances(getStockState(session), session, unitId)
      .filter((b) => b.onHand > 0)
      .map((b) => ({
        productId: b.lot.product.id,
        lotId: b.lot.id,
        lotNumber: b.lot.lotNumber,
        expiresOn: b.lot.expiresOn,
        recalled: !!recallFor(getStockState(session), b.lot),
        physical: b.onHand,
        reserved: b.expired ? 0 : b.reserved,
        blocked: b.expired ? 0 : b.blocked,
        expired: b.expired ? b.onHand : 0,
        available: b.available,
        daysToExpiry: b.daysToExpiry,
      }));

  const imageUrl = (id: string) => state().images[id]?.url ?? null;
  const factOf = (v: C.Vaccine): C.CatalogVaccineFact => ({
    ...v,
    aliases: (state().aliases[v.id] ?? []).map((a) => a.alias),
    products: db.products
      .filter((p) => p.vaccineId === v.id)
      .map((p) => ({ ...p, imageUrl: imageUrl(p.id), hasLeaflet: !!state().leaflets[p.id] })),
  });
  const stateOf = (allowed: boolean, failing: boolean): C.CatalogSourceState =>
    !allowed ? "restricted" : failing ? "unavailable" : "ok";
  const sourceState = (source: C.CatalogSource, allowed: boolean) =>
    stateOf(allowed, catalogMockControls.failing.includes(source));
  /** A foto e a bula mudam pela data da que estava na tela: diferente da gravada, outra pessoa mudou antes. */
  const seen = (current: string | undefined, input: string | null | undefined) => {
    if ((current ?? null) !== (input ?? null)) fail("resource.version_conflict", "seen");
  };
  const notFuture = (path: string, date: string | null) => {
    if (date && date > today(session)) fail("validation_failed", path);
  };
  function facts(scope: Scope, contractId?: string): C.CatalogFacts {
    const unitId = scope.unit.id;
    const sources: C.CatalogSources = {
      stock: sourceState("stock", true),
      prices: sourceState(
        "prices",
        contractId ? hasAt(session, unitId, "companies.read") : anyAt(unitId, "sales.read", "stock.costs.read"),
      ),
      deliveries: sourceState("deliveries", scope.mode === "management" && hasAt(session, unitId, "applications.read")),
    };
    const contract =
      contractId &&
      getCommerceStore(session).contracts.find(
        (c) => c.id === contractId && c.unitId === unitId && c.status === "active",
      );
    if (contractId && sources.prices === "ok" && !contract) fail("validation_failed", "contractId");
    const prices = new Map<string, C.CatalogPriceFact>();
    if (sources.prices === "ok")
      for (const v of db.vaccines) {
        const own = contract && contract.prices.find((p) => p.itemKind === "vaccine" && p.itemId === v.id);
        const found = contract
          ? own && { amount: own.price, source: "contract" as const, validFrom: null }
          : priceAt(unitId, v.id).price;
        if (found) prices.set(v.id, found);
      }
    return {
      unitId,
      mode: scope.mode,
      sources,
      vaccines: db.vaccines.map(factOf),
      units: [...scope.stockUnits].sort((a, b) => a.name.localeCompare(b.name)),
      doses: new Map(
        sources.stock === "ok"
          ? scope.stockUnits.map((u) => {
              const byProduct = new Map<string, number>();
              for (const l of lotsAt(u.id)) byProduct.set(l.productId, (byProduct.get(l.productId) ?? 0) + l.available);
              return [u.id, byProduct] as const;
            })
          : [],
      ),
      pendingDoses: new Map(
        [...pendingByVaccine(getStockState(session), unitId)].map(([id, row]) => [id, row.doses] as const),
      ),
      prices,
      failedDeliveries: new Map(),
    };
  }
  async function page<T>(input: C.CatalogListQuery, pick: (f: C.CatalogFacts, q: C.CatalogListQueryParsed) => T[]) {
    const q = parse(C.CatalogListQuerySchema, input);
    const f = facts(await read(q.unitId, q.mode), q.contractId);
    const blockedBy = C.catalogBlockedBy(f, q);
    const extras = { sources: f.sources, blockedBy, manufacturers: C.catalogManufacturers(f) };
    if (blockedBy.length) return { items: [], nextCursor: null, total: null, ...extras };
    const rows = pick(f, q) as (T & { id: string })[];
    return { ...paginate(rows, q), total: rows.length, ...extras };
  }
  function cardOf(f: C.CatalogFacts, p: C.VaccineProduct): C.CatalogProductCard {
    const fact = f.vaccines.flatMap((v) => v.products).find((x) => x.id === p.id)!;
    return C.CatalogProductCardSchema.parse({
      ...p,
      image: state().images[p.id] ?? null,
      leaflet: state().leaflets[p.id] ?? null,
      availability: C.catalogAvailability(f, [fact]),
      elsewhere: C.catalogElsewhere(f, [fact]),
      record: f.mode === "management" ? p : null,
    });
  }
  const vaccineOf = (id: string, mode: C.CatalogMode = "management") => {
    const row = db.vaccines.find((v) => v.id === id);
    return row && (mode === "management" || row.status === "active") ? row : fail("resource.not_found");
  };
  const productOf = (id: string) => db.products.find((p) => p.id === id) ?? fail("resource.not_found");
  const sheetOf = (id: string, input: { version: number }, ...from: C.CatalogClinicalStatus[]) => {
    const row = state().sheets.find((s) => s.id === id) ?? fail("resource.not_found");
    version(row, input);
    if (!from.includes(row.status)) fail("catalog.sheet_transition");
    return row;
  };
  const sheetBody = (input: {
    [K in C.CatalogClinicalField | "sourceTitle" | "sourceEdition" | "sourceDate" | "sourceUrl"]: string | null;
  }) => ({
    content: Object.fromEntries(
      C.CATALOG_CLINICAL_FIELDS.map((f) => [f, input[f]]),
    ) as C.CatalogClinicalSheet["content"],
    source: {
      title: input.sourceTitle,
      edition: input.sourceEdition,
      date: input.sourceDate,
      url: input.sourceUrl,
    },
  });
  function stepSheet(row: C.CatalogClinicalSheet, change: Partial<C.CatalogClinicalSheet>, action: C.AuditAction) {
    Object.assign(row, change, { version: row.version + 1, updated: stamp(session) });
    logCatalog(session, row.vaccineId, {
      action,
      entityType: "vaccine_sheet",
      entityLabel: vaccineOf(row.vaccineId).name,
      changes: [{ field: "revision", before: null, after: row.revision }],
    });
    return structuredClone(row);
  }
  const sums = (lots: ReturnType<typeof lotsAt>) =>
    Object.fromEntries(
      (["physical", "reserved", "blocked", "expired", "available"] as const).map((key) => [
        key,
        lots.reduce((n, l) => n + l[key], 0),
      ]),
    ) as Record<"physical" | "reserved" | "blocked" | "expired" | "available", number>;

  return {
    vaccines: (input) =>
      page(input, (f, q) => C.listCatalogVaccines(f, q).map((h) => C.catalogVaccineRow(f, h.item, h.match))),
    products: (input) =>
      page(input, (f, q) => C.listCatalogProducts(f, q).map((h) => C.catalogProductRow(f, h.item, h.match))),
    async indicators(input) {
      const q = parse(C.CatalogIndicatorsQuerySchema, input);
      const scope = await read(q.unitId, "management");
      return C.catalogIndicators(facts(scope, q.contractId), q.status, now());
    },
    async similar(input) {
      await manage();
      return {
        items: C.similarCatalogRecords(db.vaccines.map(factOf), parse(C.CatalogSimilarQuerySchema, input)),
      };
    },
    async compare(input) {
      const q = parse(C.CatalogCompareQuerySchema, input);
      const scope = await read(q.unitId);
      const f = facts(scope);
      const column = (vaccineId: string, productId: string | null): C.CatalogCompare["columns"] => {
        const vaccine = f.vaccines.find((v) => v.id === vaccineId && v.status === "active");
        const product = productId ? db.products.find((p) => p.id === productId && p.status === "active") : null;
        if (!vaccine || product === undefined) return [];
        const products = vaccine.products.filter((p) => !productId || p.id === productId);
        const own = state().sheets.filter((s) => s.vaccineId === vaccineId && s.status === "published");
        const { record: _record, ...card } = product ? cardOf(f, product) : { record: null };
        void _record;
        return [
          {
            key: productId ?? vaccineId,
            vaccine: {
              id: vaccine.id,
              name: vaccine.name,
              abbreviation: vaccine.abbreviation,
              route: vaccine.route,
              immunizerType: vaccine.immunizerType,
              status: vaccine.status,
            },
            product: product ? (card as Omit<C.CatalogProductCard, "record">) : null,
            clinical: own.find((s) => s.productId === productId) ?? own.find((s) => s.productId === null) ?? null,
            units: scope.stockUnits.map((u) => ({
              unitId: u.id,
              unitName: u.name,
              availability: C.catalogAvailability(f, products, null, u.id),
              price: C.catalogPrice(
                scope.priceUnits.some((p) => p.id === u.id) ? f.sources.prices : "restricted",
                priceAt(u.id, vaccineId).price,
              ),
            })),
          },
        ];
      };
      const columns = [
        ...(q.products ?? []).flatMap((id) => {
          const product = db.products.find((p) => p.id === id);
          return product ? column(product.vaccineId, id) : [];
        }),
        ...(q.vaccines ?? []).flatMap((id) => column(id, null)),
      ];
      return structuredClone({
        unitId: scope.unit.id,
        sources: f.sources,
        columns,
        missing: (q.products?.length ?? 0) + (q.vaccines?.length ?? 0) - columns.length,
        checkedAt: now(),
      });
    },
    async detail(id, input) {
      const q = parse(C.CatalogContextQuerySchema, input);
      const scope = await read(q.unitId, q.mode);
      const record = vaccineOf(id, q.mode);
      const f = facts(scope);
      const fact = f.vaccines.find((v) => v.id === id)!;
      const products = db.products
        .filter((p) => p.vaccineId === id && (q.mode === "management" || p.status === "active"))
        .sort((a, b) => a.status.localeCompare(b.status) || a.tradeName.localeCompare(b.tradeName));
      return structuredClone({
        unitId: scope.unit.id,
        unitName: scope.unit.name,
        mode: q.mode,
        sources: f.sources,
        row: C.catalogVaccineRow(f, fact),
        cardGroup: record.cardGroup,
        aliases: (state().aliases[id] ?? []).map((a) => (q.mode === "management" ? a : { ...a, created: null })),
        products: products.map((p) => cardOf(f, p)),
        record:
          q.mode === "management"
            ? C.VaccineSchema.parse({ ...record, productCount: C.activeProducts(fact).length })
            : null,
      });
    },
    async stock(id, input) {
      const q = parse(C.CatalogContextQuerySchema, input);
      const scope = await read(q.unitId, q.mode);
      vaccineOf(id, q.mode);
      if (catalogMockControls.failing.includes("stock")) fail("internal_error");
      const products = db.products.filter((p) => p.vaccineId === id);
      return {
        units: scope.stockUnits.map((u) => {
          const here = lotsAt(u.id).filter((l) => products.some((p) => p.id === l.productId));
          return {
            unitId: u.id,
            unitName: u.name,
            pendingDoses: pendingByVaccine(getStockState(session), u.id).get(id)?.doses ?? 0,
            ...sums(here),
            products: products
              .filter((p) => p.status === "active" || q.mode === "management" || here.some((l) => l.productId === p.id))
              .map((p) => {
                const own = here.filter((l) => l.productId === p.id);
                return {
                  productId: p.id,
                  tradeName: p.tradeName,
                  manufacturer: p.manufacturer,
                  status: p.status,
                  dosesPerVial: p.dosesPerVial,
                  ...sums(own),
                  lots:
                    q.mode === "management" && hasAt(session, u.id, "stock.read")
                      ? own.map((lot) =>
                          C.CatalogStockLotSchema.parse({ ...lot, band: C.expiryBandOf(lot.daysToExpiry) }),
                        )
                      : null,
                };
              }),
          };
        }),
        checkedAt: now(),
      };
    },
    async commercial(id, input) {
      const q = parse(C.CatalogContextQuerySchema, input);
      const scope = await read(q.unitId, q.mode);
      vaccineOf(id, q.mode);
      if (catalogMockControls.failing.includes("prices")) fail("internal_error");
      const commerce = getCommerceStore(session);
      const management = q.mode === "management";
      const costAt = (unitId: string) => management && hasAt(session, unitId, "stock.costs.read");
      // A empresa e o preço combinado com ela são negociação: só na Gestão.
      const contractUnits = management ? session.units.filter((u) => hasAt(session, u.id, "companies.read")) : [];
      const part = (name: CommercialPart, allowed: boolean) =>
        stateOf(allowed, catalogMockControls.failingParts.includes(name));
      const sources: C.CatalogCommercial["sources"] = {
        costs: part(
          "costs",
          scope.priceUnits.some((u) => costAt(u.id)),
        ),
        packages: part("packages", hasAt(session, scope.unit.id, "packages.read")),
        contracts: part("contracts", contractUnits.length > 0),
      };
      return structuredClone({
        sources,
        prices: scope.priceUnits.map((u) => {
          const at = priceAt(u.id, id);
          return {
            unitId: u.id,
            unitName: u.name,
            price: C.catalogPrice("ok", at.price),
            olderThanNetwork: at.olderThanNetwork,
            scheduled: at.scheduled,
            // Custo sintético fixo: a conta verdadeira fica nos testes da API.
            cost:
              sources.costs === "ok" && costAt(u.id)
                ? {
                    perDose: at.price ? "40.0000" : null,
                    uncostedDoses: at.price ? 0 : 3,
                    grossMarginPercent: at.price ? Math.round((1 - 40 / Number(at.price.amount)) * 1000) / 10 : null,
                  }
                : null,
          };
        }),
        packages:
          sources.packages === "ok"
            ? commerce.packages
                .filter((p) => p.status === "active")
                .flatMap((p) => {
                  const item = p.versions[0]!.items.find((i) => i.vaccineId === id);
                  return item ? [{ id: p.id, name: p.name, doses: item.doses }] : [];
                })
            : null,
        contracts:
          sources.contracts === "ok"
            ? commerce.contracts
                .filter((c) => c.status === "active" && contractUnits.some((u) => u.id === c.unitId))
                .flatMap((c) => {
                  const price = c.prices.find((p) => p.itemKind === "vaccine" && p.itemId === id);
                  return price
                    ? [
                        {
                          id: c.id,
                          number: c.number,
                          companyName: c.company.tradeName ?? c.company.corporateName,
                          unitName: session.units.find((u) => u.id === c.unitId)?.name ?? "",
                          amount: price.price,
                          endsOn: c.endsOn,
                        },
                      ]
                    : [];
                })
            : null,
      });
    },
    async integrations(id, input) {
      const q = parse(C.CatalogContextQuerySchema, input);
      const f = facts(await read(q.unitId, "management"));
      vaccineOf(id);
      const vaccine = f.vaccines.find((v) => v.id === id)!;
      const sipni = (code: string | null) => (code ? { code, name: C.rndsImmunobiological(code)?.name ?? null } : null);
      return {
        sipni: sipni(vaccine.sipniCode),
        cardGroup: vaccine.cardGroup,
        alsoCovers: [...vaccine.alsoCovers],
        products: vaccine.products.map((p) => {
          const own = sipni(p.sipniCode),
            inherited = sipni(vaccine.sipniCode);
          return {
            id: p.id,
            tradeName: p.tradeName,
            status: p.status,
            sipni: own ? { ...own, inherited: false } : inherited ? { ...inherited, inherited: true } : null,
            manufacturer: p.rndsManufacturerCode
              ? {
                  code: p.rndsManufacturerCode,
                  name: C.RNDS_MANUFACTURERS.find((m) => m.code === p.rndsManufacturerCode)?.name ?? null,
                }
              : null,
          };
        }),
        issues: C.catalogIntegrationIssues(vaccine, f.sources.deliveries === "ok" ? f.failedDeliveries : null),
        deliveries:
          f.sources.deliveries === "ok"
            ? {
                counts: { pending: 0, processing: 0, confirmed: 0, error: 0, skipped: 0 },
                lastConfirmedAt: null,
                lastError: null,
              }
            : null,
        sources: f.sources,
      };
    },
    async clinical(id, input) {
      const q = parse(C.CatalogContextQuerySchema, input);
      await read(q.unitId, q.mode);
      vaccineOf(id, q.mode);
      const editor =
        q.mode === "management" &&
        (session.networkPermissions.includes("stock.catalog.manage") ||
          session.networkPermissions.includes("stock.clinical.publish"));
      const own = state()
        .sheets.filter((s) => s.vaccineId === id)
        .sort((a, b) => b.revision - a.revision);
      return structuredClone({
        published: own.filter((s) => s.status === "published"),
        open: editor ? own.filter((s) => s.status === "draft" || s.status === "in_review") : null,
        previous: editor ? own.filter((s) => s.status === "superseded") : null,
      });
    },
    async history(id, input) {
      await wait();
      const codes = session.networkPermissions;
      if (!codes.includes("stock.catalog.manage") && !codes.includes("admin.audit.read")) fail("access.forbidden");
      vaccineOf(id);
      const { items, nextCursor } = paginate(
        state().history.filter((h) => h.vaccineId === id),
        parse(C.CatalogHistoryQuerySchema, input),
      );
      return { items: items.map((h) => C.CatalogHistoryEntrySchema.parse(h)), nextCursor };
    },
    async updateAliases(id, input) {
      await manage();
      const data = parse(C.CatalogAliasesUpdateRequestSchema, input);
      const row = vaccineOf(id);
      version(row, data);
      const keys = new Set<string>();
      data.aliases.forEach((a, i) => {
        const key = C.normalizeCatalogName(a.alias);
        if (key === C.normalizeCatalogName(row.name) || keys.has(key)) fail("validation_failed", `aliases.${i}.alias`);
        keys.add(key);
      });
      const before = state().aliases[id] ?? [];
      if (
        JSON.stringify(before.map((a) => [a.alias, a.kind])) ===
        JSON.stringify(data.aliases.map((a) => [a.alias, a.kind]))
      )
        noChanges();
      state().aliases[id] = data.aliases.map(
        (a) => before.find((b) => b.alias === a.alias && b.kind === a.kind) ?? { ...a, created: stamp(session) },
      );
      touch(row);
      logCatalog(session, id, {
        action: "vaccine.aliases_updated",
        entityType: "vaccine",
        entityLabel: row.name,
        changes: [{ field: "aliases", before: before.map(aliasText), after: data.aliases.map(aliasText) }],
      });
      return C.VaccineSchema.parse(row);
    },
    async uploadImage(productId, file, input) {
      await manage();
      const { rights, seen: last } = parse(C.CatalogImageQuerySchema, input);
      const product = productOf(productId);
      if (!(C.CATALOG_IMAGE_TYPES as readonly string[]).includes(file.type) || file.size > C.CATALOG_IMAGE_MAX_BYTES)
        fail("catalog.image_invalid");
      seen(state().images[productId]?.updated.at, last);
      const image = {
        // Sem servidor de arquivos nos mocks: a própria foto vira um endereço local.
        url: `data:${file.type};base64,${btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())))}`,
        rights,
        updated: stamp(session),
      };
      state().images[productId] = image;
      logCatalog(session, product.vaccineId, {
        action: "vaccine_product.image_updated",
        entityType: "vaccine_product",
        entityLabel: product.tradeName,
      });
      return image;
    },
    async removeImage(productId, input) {
      await manage();
      const image = state().images[productId] ?? fail("resource.not_found");
      seen(image.updated.at, parse(C.CatalogSeenQuerySchema, input).seen);
      delete state().images[productId];
    },
    async saveLeaflet(productId, input) {
      await manage();
      const product = productOf(productId);
      const { url, edition, documentDate, seen: last } = parse(C.CatalogLeafletRequestSchema, input);
      notFuture("documentDate", documentDate);
      seen(state().leaflets[productId]?.verified.at, last);
      const leaflet = { url, edition, documentDate, verified: stamp(session) };
      state().leaflets[productId] = leaflet;
      logCatalog(session, product.vaccineId, {
        action: "vaccine_product.leaflet_updated",
        entityType: "vaccine_product",
        entityLabel: product.tradeName,
        changes: [{ field: "url", before: null, after: url }],
      });
      return leaflet;
    },
    async removeLeaflet(productId, input) {
      await manage();
      const leaflet = state().leaflets[productId] ?? fail("resource.not_found");
      seen(leaflet.verified.at, parse(C.CatalogSeenQuerySchema, input).seen);
      delete state().leaflets[productId];
    },
    async createSheet(vaccineId, input) {
      await manage();
      const data = parse(C.CatalogClinicalCreateRequestSchema, input);
      notFuture("sourceDate", data.sourceDate);
      const vaccine = vaccineOf(vaccineId);
      const product = data.productId ? productOf(data.productId) : null;
      if (product && product.vaccineId !== vaccineId) fail("validation_failed", "productId");
      const own = state().sheets.filter((s) => s.vaccineId === vaccineId && s.productId === data.productId);
      if (own.some((s) => s.status === "draft" || s.status === "in_review")) fail("catalog.sheet_open");
      const row: C.CatalogClinicalSheet = {
        id: crypto.randomUUID(),
        vaccineId,
        productId: data.productId,
        productName: product?.tradeName ?? null,
        revision: Math.max(0, ...own.map((s) => s.revision)) + 1,
        status: "draft",
        ...sheetBody(data),
        version: 1,
        created: stamp(session),
        updated: stamp(session),
        submitted: null,
        published: null,
        returned: null,
      };
      state().sheets.push(row);
      logCatalog(session, vaccineId, {
        action: "vaccine_sheet.drafted",
        entityType: "vaccine_sheet",
        entityLabel: vaccine.name,
        changes: [{ field: "revision", before: null, after: row.revision }],
      });
      return structuredClone(row);
    },
    async updateSheet(id, input) {
      await manage();
      const data = parse(C.CatalogClinicalUpdateRequestSchema, input);
      notFuture("sourceDate", data.sourceDate);
      return stepSheet(sheetOf(id, data, "draft"), sheetBody(data), "vaccine_sheet.updated");
    },
    async submitSheet(id, input) {
      await manage();
      const row = sheetOf(id, parse(C.VersionedRequestSchema, input), "draft");
      const gaps = C.clinicalSheetGaps({
        content: row.content,
        sourceTitle: row.source.title,
        sourceDate: row.source.date,
      });
      if (gaps.length) fail("catalog.sheet_incomplete", gaps[0]);
      return stepSheet(
        row,
        { status: "in_review", submitted: stamp(session), returned: null },
        "vaccine_sheet.submitted",
      );
    },
    async returnSheet(id, input) {
      await publisher();
      const data = parse(C.CatalogClinicalReturnRequestSchema, input);
      return stepSheet(
        sheetOf(id, data, "in_review"),
        { status: "draft", submitted: null, returned: { ...stamp(session), reason: data.reason } },
        "vaccine_sheet.returned",
      );
    },
    async publishSheet(id, input) {
      await publisher();
      const row = sheetOf(id, parse(C.VersionedRequestSchema, input), "in_review");
      const registry = catalogMockControls.registry ?? fail("catalog.registry_required");
      for (const s of state().sheets)
        if (s.vaccineId === row.vaccineId && s.productId === row.productId && s.status === "published")
          s.status = "superseded";
      return stepSheet(
        row,
        { status: "published", published: { ...stamp(session), registry } },
        "vaccine_sheet.published",
      );
    },
    async discardSheet(id, input) {
      await manage();
      return stepSheet(
        sheetOf(id, parse(C.VersionedRequestSchema, input), "draft", "in_review"),
        { status: "discarded" },
        "vaccine_sheet.discarded",
      );
    },
  };
}
