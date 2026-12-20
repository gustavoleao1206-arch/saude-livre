import * as C from "@sl/contracts";
import type { AccountingData } from "@/features/accounting/data";
import { commerceId, day, fail, find, id, page, parse, stamp, version } from "@/mocks/commerce/store";

/*
 * Imobilizado (ADR-0058) na API fictícia, com as regras da API: a depreciação é calculada pelos contratos, a compra vem do
 * Contas a pagar e o cadastro cancelado sai das contas.
 */

type Details = Pick<
  C.FixedAsset,
  | "name"
  | "kind"
  | "use"
  | "cost"
  | "acquiredOn"
  | "inServiceOn"
  | "lifeMonths"
  | "firstUsedOn"
  | "manufacturer"
  | "model"
  | "serialNumber"
  | "note"
> & { equipmentId: string | null };
export interface MockAsset extends Details {
  id: string;
  number: number;
  source: C.FixedAssetSource;
  titleId: string | null;
  unitId: string;
  moves: { id: string; fromId: string; toId: string; movedOn: string; moved: C.ReasonStamp }[];
  disposal: { kind: C.FixedAssetDisposalKind; disposedOn: string; disposed: C.ReasonStamp } | null;
  undoneDisposals: C.FixedAsset["undoneDisposals"];
  cancelled: C.ReasonStamp | null;
  created: C.PersonStamp;
  updated: C.PersonStamp | null;
  version: number;
}
export interface MockPurchase {
  titleId: string;
  description: string;
  supplierName: string;
  documentNumber: string | null;
  issuedOn: string;
  unitId: string;
  total: string;
  cancelled: boolean;
}
export interface AssetStore {
  assets: MockAsset[];
  purchases: MockPurchase[];
  equipments: C.FixedAssetOptions["equipments"];
}

export function seedAssets(s: C.SessionContext, start: string): AssetStore {
  const first = s.units[0]!;
  const asset = (number: number, details: Partial<Details> & Pick<Details, "name" | "kind" | "cost">): MockAsset => {
    const rule = C.fixedAssetKindRule(details.kind);
    return {
      id: commerceId(7900 + number),
      number,
      source: "prior",
      titleId: null,
      unitId: first.id,
      use: rule.use,
      acquiredOn: `${start}-01`,
      inServiceOn: `${start}-01`,
      lifeMonths: rule.lifeMonths ?? 120,
      firstUsedOn: null,
      manufacturer: null,
      model: null,
      serialNumber: null,
      equipmentId: null,
      note: null,
      moves: [],
      disposal: null,
      undoneDisposals: [],
      cancelled: null,
      created: stamp(s),
      updated: null,
      version: 1,
      ...details,
    };
  };
  return {
    assets: [
      asset(1, { name: "Câmara fria vertical", kind: "cold_chain", cost: "12000.00", manufacturer: "Marca Exemplo" }),
      asset(2, { name: "Notebook da recepção", kind: "computer", cost: "3000.00" }),
      asset(3, { name: "Gerador a diesel", kind: "power", cost: "24000.00", inServiceOn: null }),
    ],
    purchases: [
      {
        titleId: commerceId(7951),
        description: "Refrigerador e nobreak",
        supplierName: "Fornecedor Exemplo",
        documentNumber: "NF 900",
        issuedOn: `${start}-02`,
        unitId: first.id,
        total: "18000.00",
        cancelled: false,
      },
    ],
    equipments: [
      {
        id: commerceId(7961),
        name: "Geladeira 2 da sala de vacina",
        unitId: first.id,
        manufacturer: "Marca Exemplo",
        model: "RF-200",
        serialNumber: "SN-0002",
      },
    ],
  };
}

const error = (path: string, message: string) => fail("validation_failed", path, message);
const firstDayAfter = (month: string) => `${C.nextAccountingMonth(month)}-01`;

export type AssetMock = Pick<
  AccountingData,
  | "fixedAssets"
  | "fixedAssetOptions"
  | "fixedAsset"
  | "createFixedAsset"
  | "updateFixedAsset"
  | "moveFixedAsset"
  | "disposeFixedAsset"
  | "undoFixedAssetDisposal"
  | "cancelFixedAsset"
  | "downloadFixedAssets"
>;
export function createAssetMock(
  session: C.SessionContext,
  {
    db,
    allow,
    scope,
  }: {
    db: () => AssetStore;
    allow: (code: C.PermissionCode) => void;
    scope: (q: { legalEntityId?: string; company?: string }) => C.AccountingLegalEntity[];
  },
): AssetMock {
  const unitOf = (key: string) =>
    session.units.find((u) => u.id === key) ?? error("unitId", "Selecione uma unidade ativa");
  const ref = (key: string) => {
    const unit = unitOf(key);
    return { id: unit.id, name: unit.name };
  };
  const entityOf = (unitId: string) => scope({ legalEntityId: unitOf(unitId).legalEntityId })[0]!;
  const placeAt = (a: MockAsset, before?: string) =>
    a.moves.filter((m) => !before || m.movedOn < before).at(-1)?.toId ?? a.unitId;
  const input = (a: MockAsset): C.DepreciationInput => ({ ...a, disposedOn: a.disposal?.disposedOn ?? null });
  const registered = (titleId: string) =>
    db()
      .assets.filter((a) => a.titleId === titleId && !a.cancelled)
      .reduce((sum, a) => sum + C.moneyToCents(a.cost), 0n);

  /** O que a compra lançou no Imobilizado: a cancelada, nada. */
  const posted = (p: AssetStore["purchases"][number]) => (p.cancelled ? 0n : C.moneyToCents(p.total));

  const rowAt = (a: MockAsset, month: string): C.FixedAssetRow => {
    const end = firstDayAfter(month);
    const unitId = placeAt(a, end);
    const gone = !!a.disposal && a.disposal.disposedOn < end;
    const { before, quota, accumulated } = C.depreciationOf(input(a), month);
    return {
      ...a,
      unit: ref(unitId),
      legalEntity: entityOf(unitId),
      disposedOn: gone ? a.disposal!.disposedOn : null,
      before: C.centsToMoney(before),
      quota: C.centsToMoney(quota),
      accumulated: C.centsToMoney(accumulated),
      bookValue: gone ? "0.00" : C.centsToMoney(C.moneyToCents(a.cost) - accumulated),
    };
  };
  const view = (a: MockAsset): C.FixedAsset => {
    const row = rowAt(a, day(session).slice(0, 7));
    const purchase = db().purchases.find((p) => p.titleId === a.titleId);
    const equipment = db().equipments.find((e) => e.id === a.equipmentId);
    return parse(C.FixedAssetSchema, {
      ...a,
      ...row,
      firstUnit: ref(a.unitId),
      title: purchase
        ? {
            id: purchase.titleId,
            description: purchase.description,
            supplierName: purchase.supplierName,
            documentNumber: purchase.documentNumber,
            total: C.centsToMoney(posted(purchase)),
            registered: C.centsToMoney(registered(purchase.titleId)),
          }
        : null,
      equipment: equipment ? { id: equipment.id, name: equipment.name } : null,
      moves: a.moves.map((m) => ({ ...m, from: ref(m.fromId), to: ref(m.toId) })),
      disposal: a.disposal && {
        ...a.disposal,
        writtenOff: C.centsToMoney(C.moneyToCents(a.cost) - C.moneyToCents(row.accumulated)),
      },
      years: C.depreciationYears(input(a)),
    });
  };
  const past = (values: Record<string, string | null>) => {
    for (const [path, value] of Object.entries(values))
      if (value && value > day(session)) error(path, "Esta data ainda não chegou");
  };
  const assertEquipment = (key: string | null, except?: string) => {
    if (!key) return;
    if (!db().equipments.some((e) => e.id === key))
      error("equipmentId", "Selecione um equipamento ativo da cadeia de frio");
    if (db().assets.some((a) => a.id !== except && a.equipmentId === key && !a.cancelled && !a.disposal))
      fail("accounting.asset_equipment_taken");
  };
  /** O bem que ainda é da empresa: o baixado só aceita desfazer a baixa, e o cancelado não aceita nada. */
  const open = (key: string, v: { version: number }, disposed = false) => {
    allow("accounting.manage");
    const a = find(db().assets, key);
    version(a, v);
    if (a.cancelled || !!a.disposal !== disposed) fail("accounting.asset_invalid_transition");
    return a;
  };
  const save = (a: MockAsset, change: Partial<MockAsset>) => {
    Object.assign(a, change, { updated: stamp(session), version: a.version + 1 });
    return view(a);
  };

  return {
    async fixedAssets(query) {
      allow("accounting.read");
      const q = parse(C.FixedAssetQuerySchema, query);
      const ids = scope(q).map((e) => e.id);
      const end = firstDayAfter(q.month);
      const text = q.search?.toLowerCase();
      const rows = db()
        .assets.filter((a) => !a.cancelled && a.acquiredOn < end)
        .filter(
          (a) =>
            !text ||
            [a.name, a.manufacturer, a.model, a.serialNumber, String(a.number).padStart(4, "0")].some((v) =>
              v?.toLowerCase().includes(text),
            ),
        )
        .map((a) => rowAt(a, q.month))
        .filter((r) => ids.includes(r.legalEntity.id) && (!q.kind || r.kind === q.kind))
        .filter((r) => {
          const waiting = !r.inServiceOn || r.inServiceOn >= end;
          if (q.situation === "disposed") return !!r.disposedOn;
          // Sem situação, o bem baixado no próprio mês aparece: a quota dele está na DRE.
          if (!q.situation) return !r.disposedOn || r.disposedOn.startsWith(q.month);
          return !r.disposedOn && waiting === (q.situation === "waiting");
        })
        .sort((a, b) => a.number - b.number);
      const sum = (key: "cost" | "quota" | "accumulated" | "bookValue") =>
        C.centsToMoney(
          rows
            .filter((r) => key === "quota" || !r.disposedOn || q.situation === "disposed")
            .reduce((total, r) => total + C.moneyToCents(r[key]), 0n),
        );
      return parse(C.FixedAssetPageSchema, {
        ...page(rows, q),
        summary: {
          count: rows.length,
          cost: sum("cost"),
          quota: sum("quota"),
          accumulated: sum("accumulated"),
          bookValue: sum("bookValue"),
        },
      });
    },
    async fixedAssetOptions() {
      allow("accounting.read");
      return parse(C.FixedAssetOptionsSchema, {
        purchases: db()
          .purchases.filter((p) => !p.cancelled)
          .map((p) => ({ ...p, done: registered(p.titleId), all: C.moneyToCents(p.total) }))
          .filter((p) => p.all > p.done)
          .map((p) => ({
            ...p,
            unit: ref(p.unitId),
            legalEntityId: unitOf(p.unitId).legalEntityId,
            registered: C.centsToMoney(p.done),
            missing: C.centsToMoney(p.all - p.done),
          })),
        equipments: db().equipments.filter(
          (e) => !db().assets.some((a) => a.equipmentId === e.id && !a.cancelled && !a.disposal),
        ),
      });
    },
    async fixedAsset(key) {
      allow("accounting.read");
      return view(find(db().assets, key));
    },
    async createFixedAsset(body) {
      allow("accounting.manage");
      const v = parse(C.FixedAssetCreateRequestSchema, body);
      const unit = unitOf(v.unitId);
      past({ acquiredOn: v.acquiredOn, inServiceOn: v.inServiceOn });
      assertEquipment(v.equipmentId);
      if (v.titleId) {
        const purchase =
          db().purchases.find((p) => p.titleId === v.titleId && !p.cancelled) ??
          error("titleId", "Selecione uma conta a pagar que esteja valendo");
        if (unitOf(purchase.unitId).legalEntityId !== unit.legalEntityId)
          error("unitId", "A compra é de outro CNPJ. Cadastre na unidade que comprou e depois registre a mudança");
        if (registered(v.titleId) + C.moneyToCents(v.cost) > C.moneyToCents(purchase.total))
          fail("accounting.asset_purchase_exceeded");
      }
      const asset: MockAsset = {
        ...v,
        cost: C.centsToMoney(C.moneyToCents(v.cost)),
        id: id(),
        number: Math.max(0, ...db().assets.map((a) => a.number)) + 1,
        moves: [],
        disposal: null,
        undoneDisposals: [],
        cancelled: null,
        created: stamp(session),
        updated: null,
        version: 1,
      };
      db().assets.push(asset);
      return view(asset);
    },
    async updateFixedAsset(key, body) {
      const v = parse(C.FixedAssetUpdateRequestSchema, body);
      const a = open(key, v);
      past({ acquiredOn: v.acquiredOn, inServiceOn: v.inServiceOn });
      assertEquipment(v.equipmentId, a.id);
      if (a.moves[0] && v.acquiredOn > a.moves[0].movedOn)
        error("acquiredOn", "Este bem já tinha mudado de unidade nessa data");
      const purchase = db().purchases.find((p) => p.titleId === a.titleId);
      // Diminuir o custo é sempre possível: é a correção de quando a compra encolheu.
      const raise = C.moneyToCents(v.cost) - C.moneyToCents(a.cost);
      if (purchase && raise > 0n && registered(purchase.titleId) + raise > posted(purchase))
        fail("accounting.asset_purchase_exceeded");
      const details = { ...v, cost: C.centsToMoney(C.moneyToCents(v.cost)) };
      // A versão confere com a do bem (`open`): iguais no resto, não há o que salvar.
      if (Object.entries(details).every(([key, value]) => a[key as keyof MockAsset] === value))
        fail("validation_failed", undefined, "Nenhuma alteração para salvar");
      return save(a, details);
    },
    async moveFixedAsset(key, body) {
      const v = parse(C.FixedAssetMoveRequestSchema, body);
      const a = open(key, v);
      const from = unitOf(placeAt(a));
      const to = unitOf(v.unitId);
      if (from.id === to.id) error("unitId", "O bem já está nesta unidade");
      if (from.legalEntityCnpj.slice(0, 8) !== to.legalEntityCnpj.slice(0, 8))
        error("unitId", "Esta unidade é de outra empresa: registre a venda do bem");
      past({ movedOn: v.movedOn });
      if (v.movedOn < a.acquiredOn) error("movedOn", "A mudança vem depois da compra");
      if (v.movedOn < (a.moves.at(-1)?.movedOn ?? ""))
        error("movedOn", "A data precisa ser igual ou posterior à última mudança");
      const moved = { ...stamp(session), reason: v.reason };
      return save(a, {
        moves: [...a.moves, { id: id(), fromId: from.id, toId: to.id, movedOn: v.movedOn, moved }],
      });
    },
    async disposeFixedAsset(key, body) {
      const v = parse(C.FixedAssetDisposalRequestSchema, body);
      const a = open(key, v);
      past({ disposedOn: v.disposedOn });
      if (v.disposedOn < (a.inServiceOn ?? a.acquiredOn))
        error("disposedOn", a.inServiceOn ? "A baixa vem depois do início do uso" : "A baixa vem depois da compra");
      if (v.disposedOn < (a.moves.at(-1)?.movedOn ?? ""))
        error("disposedOn", "A data precisa ser igual ou posterior à última mudança de unidade");
      return save(a, {
        disposal: { kind: v.kind, disposedOn: v.disposedOn, disposed: { ...stamp(session), reason: v.reason } },
      });
    },
    async undoFixedAssetDisposal(key, body) {
      const v = parse(C.FixedAssetReasonRequestSchema, body);
      const a = open(key, v, true);
      assertEquipment(a.equipmentId, a.id);
      const undone = { ...stamp(session), reason: v.reason };
      return save(a, {
        disposal: null,
        undoneDisposals: [...a.undoneDisposals, { ...a.disposal!, id: id(), undone }],
      });
    },
    async cancelFixedAsset(key, body) {
      const v = parse(C.FixedAssetReasonRequestSchema, body);
      return save(open(key, v), { cancelled: { ...stamp(session), reason: v.reason } });
    },
    async downloadFixedAssets(query) {
      allow("fiscal.export");
      const q = parse(C.FixedAssetExportQuerySchema, query);
      const [first] = scope(q);
      return {
        fileName: C.fixedAssetExportFileName(q.company ?? first!.cnpj, q.month, q.format),
        blob: new Blob([C.FIXED_ASSET_EXPORT_COLUMNS.join(";")], { type: "text/csv" }),
      };
    },
  };
}
