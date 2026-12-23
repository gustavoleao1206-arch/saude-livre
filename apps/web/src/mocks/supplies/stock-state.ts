import * as C from "@sl/contracts";
import { receive, type StoredReceipt } from "./stock-receipts";
import type { MockReceiptDraft } from "./stock-receipt-drafts";
import { fail, getSuppliesStore, now, supplyId, today, type SuppliesStore } from "./store";

export interface StockState {
  sequence: number;
  lots: C.StockLotRef[];
  movements: C.StockMovement[];
  blocks: C.StockBlock[];
  receipts: StoredReceipt[];
  /** (0.81.0, ADR-0061) Conferências de nota em andamento; não movimentam o razão. */
  receiptDrafts: MockReceiptDraft[];
  /** As respostas guardadas por `Idempotency-Key`. */
  idempotency: Record<string, { body: string; result: unknown }>;
  requests: C.StockRequest[];
  openings: Record<string, C.StockOpeningRequest & { expectedMovementCount?: number }>;
  inventories: C.StockInventory[];
  counters: Record<string, string[]>;
  /** ADR-0038: frascos multidose abertos (as doses que restam e o "vencido" saem na leitura). */
  openVials: C.StockOpenVial[];
  minimums: Record<string, C.StockMinimum[]>;
  recalls: C.StockRecall[];
  equipments: C.ColdEquipment[];
  readings: C.TemperatureReading[];
  /** ADR-0045 etapa 2: código do produto no fornecedor → apresentação (aprendido no recebimento). */
  supplierCodes: MockSupplierCode[];
  /** ADR-0045 etapa 2: reservas ativas da agenda (cada uma com o seu lançamento `reserve` de 1 dose). */
  reservations: MockReservation[];
  // ADR-0045 etapa 4 (0.54.0): gestão sanitária.
  /** Avaliações técnicas dos bloqueios de qualidade (só inclusão). */
  evaluations: MockEvaluation[];
  /** Itens da agenda cujas reservas um bloqueio liberou (a `stock_block_appointment_items` da API). */
  blockItems: MockBlockItem[];
  /** Descartes formais das perdas físicas (o cancelado fica, e as perdas voltam a aguardar). */
  disposals: MockDisposal[];
  /** Arquivos dos descartes, avaliações e ocorrências (o conteúdo só sai no download). */
  attachments: MockAttachment[];
  /** Ocorrências dos equipamentos da rede de frio (só inclusão). */
  equipmentEvents: MockEquipmentEvent[];
  /** Equipamento em que o lote fica guardado na unidade (marcado por uma pessoa). */
  lotLocations: MockLotLocation[];
  /** Equipamento informado no recebimento (o `storageEquipmentId`, que não volta no recebimento). */
  receiptEquipment: Record<string, string>;
  /** (0.57.0) Cadastro pendente do saldo inicial (não é lote) e o razão dele (só inclusão). */
  pendingItems: MockPendingItem[];
  /** (ADR-0053) O custo por dose informado depois, por lote. */
  informedCosts: Record<string, string>;
  pendingMovements: MockPendingMovement[];
  // (ADR-0054 §11) Insumos: o razão (só inclusão) e o código do fornecedor aprendido no recebimento.
  consumableMovements: MockConsumableMovement[];
  consumableCodes: MockConsumableCode[];
  /** (M10a; ADR-0054 §12) As transferências, com as quantidades enviadas (quem recebe não as vê). */
  transfers: C.StockTransfer[];
}
export interface MockConsumableMovement {
  id: string;
  unitId: string;
  consumableId: string;
  kind: C.ConsumableMovementKind;
  /** Com sinal: entrada positiva, saída negativa. */
  quantity: number;
  /** O custo total do lançamento, sempre positivo, em décimos de milésimo. */
  totalTicks: bigint;
  reason: string | null;
  receipt: { id: string; invoiceNumber: number } | null;
  transfer: { id: string; number: number } | null;
  reversesId: string | null;
  recorded: C.PersonStamp;
}
export interface MockConsumableCode {
  supplierId: string;
  code: string;
  consumableId: string;
  unitsPerPackage: number;
  confirmedAt: string;
}
/** (0.57.0, ADR-0045) Registro pendente: as doses restantes mudam só pelo razão dele (`pendingMovements`). */
export interface MockPendingItem {
  id: string;
  unitId: string;
  unitName: string;
  vaccineId: string;
  vaccineName: string;
  sourceDescription: string;
  legacyCode: string | null;
  lotNumber: string | null;
  expiresOn: string | null;
  unitCostPerDose: string | null;
  dosesInitial: number;
  dosesRemaining: number;
  openingRequestId: string;
  registered: C.PersonStamp;
  completedAt: string | null;
}
export interface MockPendingMovement {
  id: string;
  itemId: string;
  kind: C.StockPendingMovementKind;
  dosesDelta: number;
  lotId: string | null;
  requestId: string | null;
  inventoryId: string | null;
  recorded: C.PersonStamp;
}
/** Lança no razão do pendente e atualiza as doses restantes (como o gatilho da API; nunca abaixo de zero). */
export function postPending(
  db: StockState,
  s: C.SessionContext,
  item: MockPendingItem,
  m: Omit<MockPendingMovement, "id" | "itemId" | "recorded">,
) {
  if (item.dosesRemaining + m.dosesDelta < 0) fail("stock.pending_doses_exceeded");
  db.pendingMovements.push({ id: stockId(db), itemId: item.id, recorded: stamp(s), ...m });
  item.dosesRemaining += m.dosesDelta;
  if (item.dosesRemaining === 0) item.completedAt = now();
}
/** As doses pendentes (abertas) de uma unidade por vacina. */
export function pendingByVaccine(db: StockState, unitId: string) {
  const out = new Map<string, { vaccineName: string; doses: number; costTicks: number; unknownCostDoses: number }>();
  for (const i of db.pendingItems) {
    if (i.unitId !== unitId || i.dosesRemaining === 0) continue;
    const row = out.get(i.vaccineId) ?? { vaccineName: i.vaccineName, doses: 0, costTicks: 0, unknownCostDoses: 0 };
    row.doses += i.dosesRemaining;
    if (i.unitCostPerDose === null) row.unknownCostDoses += i.dosesRemaining;
    else row.costTicks += Math.round(Number(i.unitCostPerDose) * 10_000) * i.dosesRemaining;
    out.set(i.vaccineId, row);
  }
  return out;
}
/** ADR-0045 etapa 4: a avaliação técnica de um bloqueio (os arquivos saem na leitura). */
export type MockEvaluation = Omit<C.StockBlockEvaluation, "attachments"> & {
  unitId: string;
  movementId: string | null;
};
export interface MockBlockItem {
  blockId: string;
  /** A reserva da agenda (o item); se ela não existe mais, o item ficou "sem dose". */
  itemId: string;
  appointmentId: string;
  startsAt: string;
  appointmentStatus: C.AppointmentStatus;
  vaccineName: string;
  patientName: string;
}
export interface MockDisposal {
  id: string;
  unitId: string;
  destination: C.StockDisposalDestination;
  companyName: string | null;
  companyDocument: string | null;
  manifestNumber: string | null;
  disposedOn: string;
  note: string | null;
  /** As perdas (movimentos `loss`); ativas enquanto o descarte não for cancelado. */
  movementIds: string[];
  created: C.PersonStamp;
  cancelled: C.ReasonStamp | null;
}
export type MockAttachment = C.StockAttachment & { unitId: string; bytes: Uint8Array<ArrayBuffer> };
export type MockEquipmentEvent = Omit<C.ColdEquipmentEvent, "attachments"> & { unitId: string };
export interface MockLotLocation {
  unitId: string;
  lotId: string;
  equipmentId: string;
  updated: C.PersonStamp;
}
export interface MockSupplierCode {
  id: string;
  supplierId: string;
  code: string;
  productId: string;
  commercialUnit: C.CommercialUnit;
  confirmed: C.PersonStamp;
  lastReceiptId: string | null;
  lastUsedAt: string;
  /** (0.93.0) Como a nota veio na última confirmação. */
  invoiceDescription?: string | null;
  invoiceGtin?: string | null;
  invoiceUnit?: string | null;
}
export interface MockReservation {
  id: string;
  unitId: string;
  lotId: string;
  vaccineId: string;
  appointmentId: string;
  startsAt: string;
  appointmentStatus: C.AppointmentStatus;
  patientName: string;
  fromPackage: boolean;
  createdAt: string;
}
export const stamp = (s: C.SessionContext): C.PersonStamp => ({ userId: s.user.id, name: s.user.name, at: now() });
export const hasAt = (s: C.SessionContext, unitId: string, code: C.PermissionCode) =>
  s.units.some((u) => u.id === unitId) &&
  (unitId === s.activeUnitId ? s.permissions : s.networkPermissions).includes(code);
export function unit(s: C.SessionContext, id: string, code: C.PermissionCode = "stock.read") {
  if (!hasAt(s, id, "stock.read") || !hasAt(s, id, code)) fail("access.forbidden");
  return s.units.find((u) => u.id === id)!;
}
export const stockId = (db: StockState) => supplyId(++db.sequence);
export const daysUntil = (s: C.SessionContext, date: string, unitId: string) =>
  Math.round((Date.parse(date) - Date.parse(today(s, unitId))) / 86400000);
export const dateInUnit = (s: C.SessionContext, at: string, id: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: s.units.find((u) => u.id === id)?.timezone ?? "America/Maceio",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
export const inPeriod = (s: C.SessionContext, at: string, id: string, q: { from?: string; to?: string }) => {
  const day = dateInUnit(s, at, id);
  return (!q.from || day >= q.from) && (!q.to || day <= q.to);
};
export function lot(db: StockState, id: string) {
  return db.lots.find((l) => l.id === id) ?? fail("resource.not_found");
}
export function ensureLot(
  db: StockState,
  supplies: SuppliesStore,
  input: { productId: string; lotNumber: string; expiresOn: string; manufacturedOn?: unknown },
  path = "lotNumber",
) {
  const number = C.normalizeLotNumber(input.lotNumber);
  const existing = db.lots.find((l) => l.product.id === input.productId && l.lotNumber === number);
  if (existing) {
    if (existing.expiresOn !== input.expiresOn) fail("stock.lot_mismatch", path);
    return existing;
  }
  const p = supplies.products.find((p) => p.id === input.productId) ?? fail("validation_failed", "productId");
  p.locked = true;
  const created = C.StockLotRefSchema.parse({
    id: stockId(db),
    lotNumber: number,
    expiresOn: input.expiresOn,
    manufacturedOn: input.manufacturedOn || null,
    product: { ...p, id: p.id },
  });
  db.lots.push(created);
  return created;
}
/**
 * (ADR-0045 etapa 4, como a API) Doses do bloqueio já comprometidas com pedidos pendentes (perda acima do limite ou
 * devolução): ficam nele até a decisão e não se liberam, não se avaliam nem entram em outra perda ou devolução.
 */
export function committedOn(db: StockState, blockId: string, exceptRequestId: string | null = null): number {
  return db.requests
    .filter((r) => r.status === "pending" && r.id !== exceptRequestId)
    .flatMap((r) => r.lines)
    .filter((v) => v.blockId === blockId)
    .reduce((sum, v) => sum + v.doses, 0);
}
export function recallFor(db: StockState, l: C.StockLotRef) {
  return db.recalls.find(
    (r) =>
      r.active &&
      r.lotNumber === l.lotNumber &&
      ((r.vaccineId !== null && r.vaccineId === l.product.vaccineId) ||
        (r.manufacturer !== null &&
          r.manufacturer.toLocaleLowerCase("pt-BR") === l.product.manufacturer.toLocaleLowerCase("pt-BR"))),
  );
}
export function balance(db: StockState, s: C.SessionContext, unitId: string, l: C.StockLotRef): C.StockBalance {
  const sums = db.movements
    .filter((m) => m.unitId === unitId && m.lot.id === l.id)
    .reduce(
      (a, m) => ({
        onHand: a.onHand + m.onHandDelta,
        reserved: a.reserved + m.reservedDelta,
        blocked: a.blocked + m.blockedDelta,
      }),
      { onHand: 0, reserved: 0, blocked: 0 },
    );
  const daysToExpiry = daysUntil(s, l.expiresOn, unitId);
  return C.StockBalanceSchema.parse({
    unitId,
    unitName: s.units.find((u) => u.id === unitId)?.name ?? "Unidade sintética",
    lot: l,
    ...sums,
    available: daysToExpiry < 0 ? 0 : sums.onHand - sums.reserved - sums.blocked,
    expired: daysToExpiry < 0,
    daysToExpiry,
    recallActive: !!recallFor(db, l),
  });
}
export function balances(db: StockState, s: C.SessionContext, unitId: string) {
  return db.lots
    .filter((l) => db.movements.some((m) => m.unitId === unitId && m.lot.id === l.id))
    .map((l) => balance(db, s, unitId, l))
    .sort((a, b) => a.lot.expiresOn.localeCompare(b.lot.expiresOn) || a.lot.id.localeCompare(b.lot.id));
}
export function mayRelease(s: C.SessionContext, b: C.StockBlock) {
  const permission = C.STOCK_BLOCK_RELEASE_PERMISSION[b.origin] as C.PermissionCode | null;
  return (
    b.dosesRemaining > 0 &&
    permission !== null &&
    (b.origin === "recall" ? s.networkPermissions.includes(permission) : hasAt(s, b.unitId, permission))
  );
}
/** ADR-0045 etapa 4: os arquivos de um registro (sem o conteúdo), na ordem de envio. */
export function attachmentsOf(db: StockState, ownerType: C.StockAttachmentOwner, ownerId: string): C.StockAttachment[] {
  return db.attachments
    .filter((a) => a.ownerType === ownerType && a.ownerId === ownerId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, ownerType, ownerId, fileName, contentType, sizeBytes, document, created }) =>
      C.StockAttachmentSchema.parse({ id, ownerType, ownerId, fileName, contentType, sizeBytes, document, created }),
    );
}
/** O equipamento do recebimento mais recente (não estornado) do lote na unidade. */
function receiptEquipmentOf(db: StockState, unitId: string, lotId: string) {
  return (
    db.receipts
      .filter(
        (r) =>
          r.unitId === unitId &&
          !r.reversed &&
          db.receiptEquipment[r.id] &&
          r.items.some((i) => i.lots.some((l) => l.lot.id === lotId)),
      )
      .sort((a, b) => b.received.at.localeCompare(a.received.at) || b.id.localeCompare(a.id))
      .map((r) => db.receiptEquipment[r.id]!)[0] ?? null
  );
}
/**
 * ADR-0045 etapa 4 (a `lotLocations` da API): onde ficam os lotes com doses em mãos. O vínculo marcado (`set`) ou, sem
 * ele, o equipamento do recebimento mais recente do lote na unidade (`receipt`); sem nenhum dos dois, o lote não entra.
 */
export function lotLocations(
  db: StockState,
  s: C.SessionContext,
  filter: { unitIds: readonly string[]; equipmentId?: string; lotId?: string },
) {
  return filter.unitIds.flatMap((unitId) =>
    balances(db, s, unitId).flatMap((b) => {
      if (b.onHand <= 0 || (filter.lotId && b.lot.id !== filter.lotId)) return [];
      const set = db.lotLocations.find((l) => l.unitId === unitId && l.lotId === b.lot.id);
      const equipmentId = set?.equipmentId ?? receiptEquipmentOf(db, unitId, b.lot.id);
      if (!equipmentId || (filter.equipmentId && equipmentId !== filter.equipmentId)) return [];
      return [{ unitId, equipmentId, source: set ? ("set" as const) : ("receipt" as const), balance: b }];
    }),
  );
}
export function newBlock(
  db: StockState,
  s: C.SessionContext,
  unitId: string,
  l: C.StockLotRef,
  doses: number,
  origin: C.StockBlockOrigin,
  reason: string,
  refs: {
    receiptId?: string;
    recallId?: string;
    quarantineReason?: C.StockQuarantineReason | null;
    equipmentId?: string | null;
    readingId?: string | null;
  } = {},
) {
  const b = C.StockBlockSchema.parse({
    id: stockId(db),
    scope: origin === "recall" ? "network" : "unit",
    unitId,
    unitName: s.units.find((u) => u.id === unitId)?.name ?? "Unidade sintética",
    lot: l,
    origin,
    reason,
    dosesInitial: doses,
    dosesRemaining: 0,
    recallId: refs.recallId ?? null,
    receiptId: refs.receiptId ?? null,
    quarantineReason: refs.quarantineReason ?? null,
    equipmentId: refs.equipmentId ?? null,
    readingId: refs.readingId ?? null,
    // Calculados na leitura (`blockView`).
    awaitingEvaluation: false,
    affectedAppointments: 0,
    created: stamp(s),
    ended: null,
    canRelease: false,
  });
  db.blocks.push(b);
  return b;
}
/** Único escritor do razão e das doses restantes de cada bloqueio. */
export function post(
  db: StockState,
  s: C.SessionContext,
  input: Pick<C.StockMovement, "unitId" | "lot" | "kind" | "onHandDelta"> & Partial<C.StockMovement>,
) {
  const m = C.StockMovementSchema.parse({
    id: stockId(db),
    unitName: s.units.find((u) => u.id === input.unitId)?.name ?? "Unidade sintética",
    reservedDelta: 0,
    blockedDelta: 0,
    reason: null,
    note: null,
    receiptId: null,
    blockId: null,
    inventoryId: null,
    requestId: null,
    reversesId: null,
    recorded: stamp(s),
    ...input,
  });
  const signs = C.STOCK_MOVEMENT_SIGNS[m.kind];
  for (const [column, sign] of Object.entries(signs)) {
    const n = m[`${column}Delta` as "onHandDelta" | "reservedDelta" | "blockedDelta"];
    if (!{ "+": n > 0, "-": n < 0, "0": n === 0, "+0": n >= 0, "-0": n <= 0 }[sign]) fail("validation_failed");
  }
  const b = balance(db, s, m.unitId, m.lot);
  if (b.expired && ["reserve", "consume", "unblock"].includes(m.kind)) fail("stock.lot_expired");
  const hand = b.onHand + m.onHandDelta,
    reserved = b.reserved + m.reservedDelta,
    blocked = b.blocked + m.blockedDelta;
  if (Math.min(hand, reserved, blocked) < 0 || reserved + blocked > hand) fail("stock.insufficient_available", "doses");
  if (m.blockedDelta) {
    const block = db.blocks.find((v) => v.id === m.blockId && v.unitId === m.unitId && v.lot.id === m.lot.id);
    if (
      !block ||
      block.ended ||
      block.dosesRemaining + m.blockedDelta < 0 ||
      block.dosesRemaining + m.blockedDelta > block.dosesInitial
    )
      fail("stock.insufficient_available", "doses");
    block.dosesRemaining += m.blockedDelta;
    if (!block.dosesRemaining) block.ended = stamp(s);
  }
  db.movements.push(m);
  return m;
}
/**
 * (ADR-0045 etapa 2, erro 6) A `stock_block_move` da API: passa doses de um bloqueio a outro do mesmo lote e unidade,
 * sem passar pelo disponível (o vencido não pode ser liberado). Dois lançamentos e o saldo igual.
 */
export function moveBlock(
  db: StockState,
  s: C.SessionContext,
  from: C.StockBlock,
  to: C.StockBlock,
  doses: number,
  refs: { reason: string; requestId?: string | null },
) {
  if (from.unitId !== to.unitId || from.lot.id !== to.lot.id || from.ended || to.ended) fail("validation_failed");
  if (doses < 1 || doses > from.dosesRemaining || to.dosesRemaining + doses > to.dosesInitial)
    fail("stock.insufficient_available", "doses");
  const base = {
    unitId: from.unitId,
    unitName: from.unitName,
    lot: from.lot,
    onHandDelta: 0,
    reservedDelta: 0,
    note: null,
    receiptId: null,
    inventoryId: null,
    requestId: refs.requestId ?? null,
    reversesId: null,
    reason: refs.reason,
  };
  db.movements.push(
    C.StockMovementSchema.parse({
      ...base,
      id: stockId(db),
      kind: "unblock",
      blockedDelta: -doses,
      blockId: from.id,
      recorded: stamp(s),
    }),
    C.StockMovementSchema.parse({
      ...base,
      id: stockId(db),
      kind: "block",
      blockedDelta: doses,
      blockId: to.id,
      recorded: stamp(s),
    }),
  );
  from.dosesRemaining -= doses;
  if (!from.dosesRemaining) from.ended = stamp(s);
  to.dosesRemaining += doses;
}
/** Síncrona após autorização: falha em qualquer linha desfaz a operação inteira e os pedidos vinculados. */
export function atomic<T>(supplies: SuppliesStore, db: StockState, action: () => T): T {
  const stockBefore = structuredClone(db),
    orders = structuredClone(supplies.orders),
    products = structuredClone(supplies.products),
    consumables = structuredClone(supplies.consumables);
  try {
    return structuredClone(action());
  } catch (e) {
    Object.assign(db, stockBefore);
    supplies.orders = orders;
    supplies.products = products;
    supplies.consumables = consumables;
    throw e;
  }
}
export function getStockState(s: C.SessionContext): StockState {
  const supplies = getSuppliesStore(s);
  if (supplies.stock) return supplies.stock;
  const db: StockState = {
    sequence: 1000,
    lots: [],
    movements: [],
    blocks: [],
    receipts: [],
    receiptDrafts: [],
    idempotency: {},
    requests: [],
    openings: {},
    inventories: [],
    counters: {},
    openVials: [],
    minimums: {},
    recalls: [],
    equipments: [],
    readings: [],
    supplierCodes: [],
    reservations: [],
    evaluations: [],
    blockItems: [],
    disposals: [],
    attachments: [],
    equipmentEvents: [],
    lotLocations: [],
    receiptEquipment: {},
    pendingItems: [],
    pendingMovements: [],
    informedCosts: {},
    // Ids próprios: não mudam a sequência dos outros registros sintéticos.
    consumableMovements: [
      { index: 0, quantity: 400, ticks: 4_500n },
      { index: 1, quantity: 120, ticks: 6_200n },
    ].map(({ index, quantity, ticks }) => ({
      id: supplyId(711 + index),
      unitId: s.activeUnitId!,
      consumableId: supplyId(701 + index),
      kind: "opening" as const,
      quantity,
      totalTicks: ticks * BigInt(quantity),
      reason: "Implantação sintética",
      receipt: null,
      transfer: null,
      reversesId: null,
      recorded: stamp(s),
    })),
    consumableCodes: [],
    transfers: [],
  };
  supplies.stock = db;
  const date = (days: number) => new Date(Date.parse(today(s)) + days * 86400000).toISOString().slice(0, 10);
  [20, 45, 80, -1, 150, 180, 200].forEach((days, i) => {
    const l = ensureLot(db, supplies, {
      productId: supplies.products[i % 3]!.id,
      lotNumber: `DEMO-${i + 1}`,
      expiresOn: date(days),
    });
    post(db, s, {
      unitId: s.activeUnitId!,
      lot: l,
      kind: "opening",
      onHandDelta: 100,
      reason: "Implantação sintética",
    });
    if (i >= 4) {
      const origin = (["recall", "temperature_excursion", "pending_loss"] as const)[i - 4]!;
      const held = origin === "recall" ? 100 : 20;
      const b = newBlock(db, s, s.activeUnitId!, l, held, origin, "Bloqueio sintético");
      post(db, s, {
        unitId: b.unitId,
        lot: l,
        kind: "block",
        onHandDelta: 0,
        blockedDelta: held,
        blockId: b.id,
        reason: b.reason,
      });
      if (origin === "recall") {
        const r: C.StockRecall = {
          id: stockId(db),
          vaccineId: l.product.vaccineId,
          vaccineName: l.product.vaccineName,
          manufacturer: null,
          lotNumber: l.lotNumber,
          reason: "Recolhimento sintético",
          active: true,
          affectedBalances: 1,
          created: stamp(s),
          ended: null,
        };
        db.recalls.push(r);
        b.recallId = r.id;
      }
      if (origin === "pending_loss")
        db.requests.push({
          id: stockId(db),
          kind: "loss",
          status: "pending",
          unitId: b.unitId,
          unitName: b.unitName,
          lines: [
            {
              lot: l,
              productId: l.product.id,
              lotNumber: l.lotNumber,
              expiresOn: l.expiresOn,
              doses: 20,
              blockId: b.id,
            },
          ],
          reason: "Perda sintética",
          lossReason: "broken",
          receiptId: null,
          supplier: null,
          returnInvoiceKey: null,
          newExpiresOn: null,
          pendingLines: [],
          pendingItem: null,
          consumables: [],
          requested: { userId: supplyId(999), name: "Operador sintético", at: now() },
          decided: null,
          canDecide: false,
        });
    }
  });
  // ADR-0038: um frasco multidose aberto há 1 h (validade de 6 h, 3 doses usadas) no DEMO-2, da apresentação de 10 doses.
  const multidose = db.lots.find((l) => l.lotNumber === "DEMO-2");
  const product = supplies.products.find((p) => p.id === multidose?.product.id);
  if (multidose && product && product.dosesPerVial > 1 && product.openVialHours) {
    const openedAt = Date.parse(now()) - 3_600_000;
    db.openVials.push({
      id: stockId(db),
      unitId: s.activeUnitId!,
      unitName: s.units.find((u) => u.id === s.activeUnitId)!.name,
      lot: multidose,
      status: "open",
      dosesPerVial: product.dosesPerVial,
      openVialHours: product.openVialHours,
      dosesUsed: 3,
      remainingDoses: 7,
      opened: { userId: supplyId(999), name: "Operador sintético", at: new Date(openedAt).toISOString() },
      expiresAt: new Date(openedAt + product.openVialHours * 3_600_000).toISOString(),
      expired: false,
      closedAt: null,
      closeReason: null,
    });
  }
  const other = s.units.find((u) => u.id !== s.activeUnitId);
  if (other) {
    // Unidade de demonstração ainda em implantação: nenhum movimento no razão.
    db.inventories.push({
      id: stockId(db),
      unitId: other.id,
      unitName: other.name,
      status: "open",
      scope: "full",
      day: today(s, other.id),
      dayLots: [],
      counts: [],
      uncountedLots: 0,
      pendingCounts: [],
      uncountedPendingItems: 0,
      opened: stamp(s),
      submitted: null,
      approved: null,
      cancelled: null,
      canApprove: false,
      version: 1,
    });
  }
  // ADR-0045 etapa 2: três reservas da agenda (uma normal, uma com o lote vencendo antes do dia, uma de horário que
  // passou num lote com doses bloqueadas), cada uma com o seu lançamento `reserve` de 1 dose, como a agenda real faz.
  // Ficam no DEMO-3 (vence em 80 dias) e no DEMO-6 (excursão de temperatura): os testes antigos contam com o
  // disponível cheio do DEMO-1 e do DEMO-2.
  const hour = 3_600_000;
  const at = (days: number) => new Date(Date.parse(now()) + days * 24 * hour + 2 * hour).toISOString();
  (
    [
      ["DEMO-3", 2, "scheduled", "Maria Sintética da Silva", false],
      ["DEMO-3", 85, "confirmed", "João Fictício Souza", true],
      ["DEMO-6", -2, "scheduled", "Ana Exemplo Lima", false],
    ] as const
  ).forEach(([number, days, status, patientName, fromPackage], i) => {
    const l = db.lots.find((v) => v.lotNumber === number);
    if (!l) return;
    post(db, s, { unitId: s.activeUnitId!, lot: l, kind: "reserve", onHandDelta: 0, reservedDelta: 1 });
    db.reservations.push({
      id: stockId(db),
      unitId: s.activeUnitId!,
      lotId: l.id,
      vaccineId: l.product.vaccineId,
      appointmentId: supplyId(700 + i),
      startsAt: at(days),
      appointmentStatus: status,
      patientName,
      fromPackage,
      createdAt: new Date(Date.parse(now()) - (i + 1) * 24 * hour).toISOString(),
    });
  });
  // ADR-0045 etapa 4: no DEMO-6 (o lote com problema: excursão de temperatura), uma quarentena de 10 doses esperando a
  // avaliação técnica e uma quebra de 2 doses de dois dias atrás esperando o descarte formal (fora do limite de perdas
  // do dia). Fica no DEMO-6 porque os testes antigos leem o DEMO-7 com 100 doses e só o pedido de perda.
  const sanitary = db.lots.find((v) => v.lotNumber === "DEMO-6");
  if (sanitary) {
    const q = newBlock(
      db,
      s,
      s.activeUnitId!,
      sanitary,
      10,
      "quarantine",
      "Lacre da caixa diferente do informado na conferência (sintético)",
      { quarantineReason: "receipt_divergence" },
    );
    post(db, s, {
      unitId: q.unitId,
      lot: sanitary,
      kind: "block",
      onHandDelta: 0,
      blockedDelta: 10,
      blockId: q.id,
      reason: q.reason,
    });
    post(db, s, {
      unitId: s.activeUnitId!,
      lot: sanitary,
      kind: "loss",
      onHandDelta: -2,
      reason: "broken",
      note: "Frasco quebrado ao guardar na câmara (sintético)",
      recorded: { ...stamp(s), at: new Date(Date.parse(now()) - 2 * 24 * hour).toISOString() },
    });
  }
  db.minimums[s.activeUnitId!] = supplies.vaccines.map((v) => ({
    vaccineId: v.id,
    vaccineName: v.name,
    minDoses: 300,
    // ADR-0045: ideal e máximo de demonstração (mínimo ≤ ideal ≤ máximo).
    idealDoses: 400,
    maxDoses: 600,
  }));
  for (let i = 0; i < 2; i++) {
    const e: C.ColdEquipment = {
      id: stockId(db),
      unitId: s.activeUnitId!,
      unitName: s.units.find((u) => u.id === s.activeUnitId)!.name,
      name: `Câmara sintética ${i + 1}`,
      kind: "refrigerator",
      minC: 2,
      maxC: 8,
      locked: i === 0,
      status: "active",
      lastReading: null,
      readingLate: i === 1,
      version: 1,
      // ADR-0045 etapa 4: o cadastro completo (fictício) e os campos calculados na leitura.
      manufacturer: "Fabricante Frio Sintético",
      model: `CF-${280 + i * 120}`,
      serialNumber: `SN-SINT-${i + 1}`,
      capacityLiters: String(280 + i * 120),
      location: "Sala de vacinas",
      installedOn: date(-400 - i * 200),
      technicalResponsible: "Responsável Técnico Fictício",
      backupPower: i === 0 ? "ups" : "none",
      contingencyPlan: i === 0 ? "Levar as vacinas para a caixa térmica da sala 2." : null,
      nextCalibrationOn: null,
      nextMaintenanceOn: null,
      calibrationDue: false,
      maintenanceDue: false,
      lotsStored: 0,
      monitoring: "manual",
    };
    if (!i) {
      const r: C.TemperatureReading = {
        id: stockId(db),
        equipmentId: e.id,
        currentC: 9,
        minC: 3,
        maxC: 10,
        rangeMinC: 2,
        rangeMaxC: 8,
        outOfRange: true,
        measuredAt: now(),
        recorded: stamp(s),
        correctsId: null,
        correctionReason: null,
        correctedById: null,
        awaitingConfirmation: false,
        confirmed: null,
      };
      db.readings.push(r);
      e.lastReading = r;
      // ADR-0045 etapa 4: a manutenção preventiva de 10 dias atrás, com a próxima em 170 dias (em dia).
      const startedAt = new Date(Date.parse(now()) - 10 * 24 * hour).toISOString();
      db.equipmentEvents.push({
        id: stockId(db),
        equipmentId: e.id,
        unitId: e.unitId,
        kind: "maintenance",
        startedAt,
        endedAt: new Date(Date.parse(startedAt) + 2 * hour).toISOString(),
        description: "Manutenção preventiva sintética: limpeza do condensador e troca da borracha da porta.",
        nextDueOn: date(170),
        reference: "OS-SINT-0001",
        recorded: { ...stamp(s), at: startedAt },
      });
    }
    db.equipments.push(e);
  }
  // Recebimentos históricos foram feitos com fornecedor/apresentação ativos.
  // Mudanças no cadastro antes da primeira visita ao estoque não invalidam as sementes.
  const seedSupplies = {
    ...supplies,
    suppliers: supplies.suppliers.map((v) => ({ ...v, status: "active" as const })),
    products: supplies.products.map((v) => ({ ...v, status: "active" as const })),
  };
  const seedSession = {
    ...s,
    permissions: [...s.permissions, "stock.receive", "stock.read"] as C.PermissionCode[],
    user: { ...s.user, id: supplyId(999), name: "Operador sintético" },
  };
  const order = supplies.orders.find((o) => o.status === "sent" && o.unitId === s.activeUnitId);
  for (let i = 0; i < 2; i++) {
    const issuer = supplies.suppliers[0]!;
    const prefix = `272611${issuer.cnpj}55001${String(9001 + i).padStart(9, "0")}100001234`;
    const doses = 10;
    receive(db, seedSupplies, seedSession, {
      unitId: s.activeUnitId!,
      supplierId: issuer.id,
      invoice: {
        accessKey: prefix + C.nfeAccessKeyCheckDigit(prefix),
        number: 9001 + i,
        series: 1,
        issuedOn: today(s),
        issuerCnpj: issuer.cnpj,
        recipientCnpj: s.units.find((u) => u.id === s.activeUnitId)!.legalEntityCnpj,
        total: "150.00",
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: i === 1 || !order ? "Urgência sintética" : null,
      items: [
        {
          productId: supplies.products[0]!.id,
          orderItemId: i === 0 ? (order?.items[0]?.id ?? null) : null,
          commercialUnit: "dose",
          quantity: doses,
          costs: { product: "150.00" },
          lots: [{ lotNumber: `NF-DEMO-${i + 1}`, expiresOn: date(240), doses }],
        },
      ],
    });
  }
  return db;
}
