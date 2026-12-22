import * as C from "@sl/contracts";
import type { z } from "zod";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { StockData } from "@/features/stock/data";
import { receiptDocumentFileProblem } from "@/features/stock/receipt-files";
import { authorize, fail, getSuppliesStore, now, paginate, parse, suppliesMockControls, today, version } from "./store";
import {
  atomic,
  balance,
  committedOn,
  balances,
  dateInUnit,
  ensureLot,
  getStockState,
  hasAt,
  inPeriod,
  lot,
  mayRelease,
  moveBlock,
  newBlock,
  pendingByVaccine,
  post,
  postPending,
  recallFor,
  stamp,
  stockId,
  unit,
  type MockPendingItem,
} from "./stock-state";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import { storeNfeMock } from "@/mocks/fiscal/nfe";
import { headOfficeUnitOf, mockReceiptDocumentDraft, receive, reversible } from "./stock-receipts";
import { createColdChainMock } from "./cold-chain";
import { createStockAutomationMock } from "./stock-automation";
import { createStockCenterMock } from "./stock-center";
import { createStockConsumablesMock, postConsumable } from "./stock-consumables";
import { createReceiptDraftsMock, endReceiptDraft, replayable } from "./stock-receipt-drafts";
import { createStockCostsMock } from "./stock-costs";
import { createStockIntelligenceMock } from "./stock-intelligence";
import { createStockSanitaryMock } from "./stock-sanitary";
import { createStockInsightsMock } from "./stock-insights";
import { applyAlertRules, createStockManagementMock } from "./stock-management";

export function createStockMock(session: C.SessionContext): StockData {
  const supplies = getSuppliesStore(session),
    db = getStockState(session);
  const read = () => authorize(session, "stock.read");
  async function write(permission: C.PermissionCode, network = false) {
    await read();
    await authorize(session, permission, network);
  }
  const tx = <T>(fn: () => T) => atomic(supplies, db, fn);
  const visible = (unitId: string, requested?: string) =>
    hasAt(session, unitId, "stock.read") && (!requested || unitId === requested);
  function inputUnit(id: string, permission: C.PermissionCode = "stock.read") {
    if (!hasAt(session, id, "stock.read") || !hasAt(session, id, permission)) fail("validation_failed", "unitId");
    return unit(session, id, permission);
  }
  const currentLot = (ref: C.StockLotRef) => db.lots.find((l) => l.id === ref.id) ?? ref;
  const receiptView = (r: C.StockReceipt) => {
    const financial = hasAt(session, r.unitId, "stock.costs.read");
    return C.StockReceiptSchema.parse({
      ...r,
      xmlStored: getNfeStore(session).notes.some((n) => n.note.accessKey === r.invoice.accessKey),
      invoice: { ...r.invoice, total: financial ? r.invoice.total : null },
      items: r.items.map((i) => ({
        ...i,
        ...(financial ? {} : { acquisitionCost: null, unitCostPerDose: null, priceVariancePercent: null }),
        lots: i.lots.map((v) => ({ ...v, lot: currentLot(v.lot) })),
      })),
      consumables: r.consumables.map((c) => (financial ? c : { ...c, acquisitionCost: null, unitCost: null })),
    });
  };
  function assertOpeningAllowed(unitId: string) {
    if (db.movements.some((m) => m.unitId === unitId && m.kind !== "opening")) fail("stock.opening_closed");
  }
  function findReceipt(id: string) {
    const r = db.receipts.find((r) => r.id === id) ?? fail("resource.not_found");
    unit(session, r.unitId);
    return r;
  }
  function findRequest(id: string) {
    const r = db.requests.find((r) => r.id === id) ?? fail("resource.not_found");
    unit(session, r.unitId);
    return r;
  }
  function findInventory(id: string) {
    const r = db.inventories.find((r) => r.id === id) ?? fail("resource.not_found");
    unit(session, r.unitId);
    return r;
  }
  /** (0.57.0) Cadastro pendente que a pessoa lê (fora disso, não existe). */
  function findPending(id: string) {
    const i = db.pendingItems.find((i) => i.id === id) ?? fail("resource.not_found");
    if (!hasAt(session, i.unitId, "stock.read")) fail("resource.not_found");
    return i;
  }
  function pendingView(i: MockPendingItem): C.StockPendingItem {
    return C.StockPendingItemSchema.parse({
      id: i.id,
      unitId: i.unitId,
      unitName: i.unitName,
      vaccine: { id: i.vaccineId, name: i.vaccineName },
      sourceDescription: i.sourceDescription,
      legacyCode: i.legacyCode,
      lotNumber: i.lotNumber,
      expiresOn: i.expiresOn,
      expired: i.expiresOn !== null && i.expiresOn < today(session, i.unitId),
      dosesInitial: i.dosesInitial,
      dosesRemaining: i.dosesRemaining,
      status: i.dosesRemaining > 0 ? "open" : "completed",
      unitCostPerDose:
        i.unitCostPerDose !== null && hasAt(session, i.unitId, "stock.costs.read")
          ? Number(i.unitCostPerDose).toFixed(4)
          : null,
      costVisible: hasAt(session, i.unitId, "stock.costs.read"),
      openingRequestId: i.openingRequestId,
      registered: i.registered,
      completedAt: i.completedAt,
      pendingRequestId:
        db.requests.find((r) => r.kind === "pending_completion" && r.status === "pending" && r.pendingItem?.id === i.id)
          ?.id ?? null,
    });
  }
  /**
   * (0.57.0, como a API) Entrada `opening` do lote real com o pedido. Recolhimento ativo bloqueia; validade passada
   * (só ao completar o pendente) entra bloqueada como vencido.
   */
  function postOpeningLine(
    r: C.StockRequest,
    v: { productId: string; lotNumber: string; expiresOn: string; manufacturedOn?: string | null; doses: number },
    expiredOn: string | null,
  ) {
    const l = ensureLot(db, supplies, v),
      recall = recallFor(db, l),
      expired = !recall && expiredOn !== null && l.expiresOn < expiredOn;
    const b = recall
      ? newBlock(db, session, r.unitId, l, v.doses, "recall", recall.reason, { recallId: recall.id })
      : expired
        ? newBlock(
            db,
            session,
            r.unitId,
            l,
            v.doses,
            "expired",
            "Validade informada ao completar o cadastro pendente já passou: aguardando descarte",
          )
        : null;
    post(db, session, {
      unitId: r.unitId,
      lot: l,
      kind: "opening",
      onHandDelta: v.doses,
      blockedDelta: b ? v.doses : 0,
      blockId: b?.id ?? null,
      requestId: r.id,
      reason: r.reason,
    });
    return l;
  }
  const canReviewCost = (r: C.StockRequest) =>
    !r.lines.some((v) => v.documentedCost) || hasAt(session, r.unitId, "stock.costs.read");
  const movementCount = (itemId: string) => db.pendingMovements.filter((m) => m.itemId === itemId).length;
  const requestView = (r: C.StockRequest) =>
    C.StockRequestSchema.parse({
      ...r,
      lines: r.lines.map((v) => {
        const l = v.lot ? currentLot(v.lot) : null;
        const { documentedCost, ...line } = v;
        return {
          ...line,
          lot: l,
          expiresOn: l?.expiresOn ?? v.expiresOn,
          ...(documentedCost && hasAt(session, r.unitId, "stock.costs.read") ? { documentedCost } : {}),
        };
      }),
      // (0.57.0) O registro do pedido de completar com as doses que ainda estão pendentes.
      pendingItem: r.pendingItem
        ? {
            ...r.pendingItem,
            dosesRemaining: db.pendingItems.find((i) => i.id === r.pendingItem!.id)?.dosesRemaining ?? 0,
          }
        : null,
      canDecide:
        r.status === "pending" &&
        hasAt(session, r.unitId, "stock.adjust") &&
        canReviewCost(r) &&
        r.requested.userId !== session.user.id,
    });
  const blockView = (b: C.StockBlock) =>
    C.StockBlockSchema.parse({
      ...b,
      lot: currentLot(b.lot),
      // ADR-0045 etapa 2: no "vencido", a ação é o descarte (perda com o bloqueio, `stock.loss`).
      canRelease:
        b.origin === "expired"
          ? b.dosesRemaining > 0 && hasAt(session, b.unitId, "stock.loss")
          : mayRelease(session, b),
      // ADR-0045 etapa 4: a quarentena e os bloqueios de temperatura terminam só pela avaliação técnica.
      awaitingEvaluation: b.ended === null && b.dosesRemaining > 0 && C.isEvaluatedBlockOrigin(b.origin),
      affectedAppointments: new Set(db.blockItems.filter((i) => i.blockId === b.id).map((i) => i.appointmentId)).size,
    });
  /** ADR-0038: os lotes que movimentaram o físico na unidade no dia da conferência, mais os de frasco aberto. */
  function dayLotsOf(r: C.StockInventory) {
    const ids = new Set(
      db.movements
        .filter(
          (m) => m.unitId === r.unitId && m.onHandDelta !== 0 && dateInUnit(session, m.recorded.at, r.unitId) === r.day,
        )
        .map((m) => m.lot.id),
    );
    for (const v of db.openVials) if (v.unitId === r.unitId && v.status === "open") ids.add(v.lot.id);
    return [...ids].sort();
  }
  const counterIds = (r: C.StockInventory) => db.counters[r.id] ?? r.counts.map((c) => c.counted.userId);
  const vialExpired = (v: C.StockOpenVial) => v.status === "open" && Date.parse(v.expiresAt) <= Date.parse(now());
  function openVialView(v: C.StockOpenVial): C.StockOpenVial {
    const open = v.status === "open";
    const onHand = balance(db, session, v.unitId, currentLot(v.lot)).onHand;
    return C.StockOpenVialSchema.parse({
      ...v,
      lot: currentLot(v.lot),
      remainingDoses: open ? Math.max(0, Math.min(v.dosesPerVial - v.dosesUsed, onHand)) : 0,
      expired: vialExpired(v),
    });
  }
  function inventoryView(r: C.StockInventory): C.StockInventory {
    const canApprove =
      r.status === "submitted" &&
      hasAt(session, r.unitId, "stock.adjust") &&
      !(db.counters[r.id] ?? r.counts.map((c) => c.counted.userId)).includes(session.user.id);
    const reveal =
      r.status !== "open" &&
      hasAt(session, r.unitId, "stock.adjust") &&
      !(db.counters[r.id] ?? r.counts.map((c) => c.counted.userId)).includes(session.user.id);
    // A pista de quem aprova: as baixas por aplicação do lote no dia do inventário.
    const applied = (lotId: string) =>
      db.movements.filter(
        (m) =>
          m.unitId === r.unitId &&
          m.lot.id === lotId &&
          m.kind === "consume" &&
          dateInUnit(session, m.recorded.at, r.unitId) === r.day,
      ).length;
    return C.StockInventorySchema.parse({
      ...r,
      canApprove,
      dayLots: r.scope === "daily" ? dayLotsOf(r) : [],
      counts: r.counts.map((c) => ({
        ...c,
        lot: currentLot(c.lot),
        expectedDoses: reveal ? c.expectedDoses : null,
        difference: reveal ? c.difference : null,
        dayApplications: reveal ? applied(c.lot.id) : null,
      })),
      uncountedLots:
        r.status === "open"
          ? balances(db, session, r.unitId).filter((b) => b.onHand > 0 && !r.counts.some((c) => c.lot.id === b.lot.id))
              .length
          : 0,
      // (0.57.0) O cadastro pendente conta às cegas como os lotes.
      pendingCounts: r.pendingCounts.map((c) => ({
        ...c,
        expectedDoses: reveal ? c.expectedDoses : null,
        difference: reveal ? c.difference : null,
      })),
      uncountedPendingItems:
        r.status === "open" && r.scope === "full"
          ? db.pendingItems.filter(
              (i) =>
                i.unitId === r.unitId &&
                i.dosesRemaining > 0 &&
                !r.pendingCounts.some((c) => c.pendingItem.id === i.id),
            ).length
          : 0,
    });
  }
  function request(
    kind: C.StockRequestKind,
    unitId: string,
    reason: string,
    lines: C.StockRequest["lines"],
    extra: Partial<C.StockRequest> = {},
  ) {
    const r = C.StockRequestSchema.parse({
      id: stockId(db),
      kind,
      unitId,
      unitName: unit(session, unitId).name,
      status: "pending",
      reason,
      lines,
      lossReason: null,
      receiptId: null,
      supplier: null,
      returnInvoiceKey: null,
      newExpiresOn: null,
      pendingLines: [],
      pendingItem: null,
      requested: stamp(session),
      decided: null,
      canDecide: false,
      ...extra,
    });
    db.requests.push(r);
    return requestView(r);
  }
  function line(l: C.StockLotRef, doses: number, blockId: string | null = null): C.StockRequest["lines"][number] {
    return { lot: l, productId: l.product.id, lotNumber: l.lotNumber, expiresOn: l.expiresOn, doses, blockId };
  }
  function source(
    unitId: string,
    l: C.StockLotRef,
    doses: number,
    blockId: string | null,
    allowExpired = false,
    /** Na aprovação, o próprio pedido não conta como comprometido. */
    requestId: string | null = null,
  ) {
    if (blockId) {
      const b =
        db.blocks.find((b) => b.id === blockId && b.unitId === unitId && b.lot.id === l.id) ??
        fail("resource.not_found");
      if (b.dosesRemaining - committedOn(db, b.id, requestId) < doses) fail("stock.insufficient_available", "doses");
      return b;
    }
    const b = balance(db, session, unitId, l);
    if ((allowExpired ? b.onHand - b.reserved - b.blocked : b.available) < doses)
      fail("stock.insufficient_available", "doses");
    return null;
  }
  function block(
    unitId: string,
    l: C.StockLotRef,
    doses: number,
    origin: C.StockBlockOrigin,
    reason: string,
    refs: Parameters<typeof newBlock>[7] = {},
  ) {
    source(unitId, l, doses, null, true);
    const created = newBlock(db, session, unitId, l, doses, origin, reason, refs);
    post(db, session, {
      unitId,
      lot: l,
      kind: "block",
      onHandDelta: 0,
      blockedDelta: doses,
      blockId: created.id,
      reason,
    });
    return created;
  }
  function remove(r: C.StockRequest, l: C.StockRequest["lines"][number], kind: "loss" | "return_to_supplier") {
    const ref = lot(db, l.lot!.id);
    source(r.unitId, ref, l.doses, l.blockId, kind === "loss", r.id);
    post(db, session, {
      unitId: r.unitId,
      lot: ref,
      kind,
      onHandDelta: -l.doses,
      blockedDelta: l.blockId ? -l.doses : 0,
      blockId: l.blockId,
      requestId: r.id,
      receiptId: r.receiptId,
      // Como a API: na perda, o motivo do catálogo no razão e o texto como observação.
      ...(kind === "loss" ? { reason: r.lossReason ?? "other", note: r.reason } : { reason: r.reason }),
    });
  }
  function summary(unitId: string): C.StockVaccineSummary[] {
    const rows = balances(db, session, unitId);
    return supplies.vaccines.map((v) => {
      const bs = rows.filter((b) => b.lot.product.vaccineId === v.id),
        minimumDoses = db.minimums[unitId]?.find((m) => m.vaccineId === v.id)?.minDoses ?? null;
      const total = (key: "onHand" | "reserved" | "blocked" | "available") => bs.reduce((n, b) => n + b[key], 0);
      return {
        vaccineId: v.id,
        vaccineName: v.name,
        onHand: total("onHand"),
        reserved: total("reserved"),
        blocked: total("blocked"),
        available: total("available"),
        minimumDoses,
        belowMinimum: minimumDoses !== null && total("available") < minimumDoses,
        nextFefoLot: bs.find((b) => b.available > 0 && !b.recallActive)?.lot ?? null,
        nearestExpiry: bs.find((b) => b.onHand > 0)?.lot.expiresOn ?? null,
        expiredWithBalance: bs.filter((b) => b.expired).reduce((n, b) => n + b.onHand, 0),
      };
    });
  }
  /**
   * A perda dentro de uma transação aberta (a `lossInTransaction` da API): pela tela de perdas ou (ADR-0045 etapa 4)
   * pelo descarte da avaliação técnica, que já conferiu `stock.quality.release`. Até o limite do dia, lança a perda;
   * acima, vira o pedido de perda com as doses bloqueadas.
   */
  function loss(data: z.output<typeof C.StockLossCreateRequestSchema>, options: { evaluation: boolean }) {
    const l = lot(db, data.lotId),
      b = source(data.unitId, l, data.doses, data.blockId, true);
    // ADR-0045 etapa 4: a quarentena e os bloqueios de temperatura terminam só pela avaliação técnica.
    if (b && C.isEvaluatedBlockOrigin(b.origin) && !options.evaluation) fail("stock.evaluation_required");
    // ADR-0045 etapa 2: o bloqueio "vencido" não se libera, mas se descarta com `stock.loss`.
    if (b && b.origin !== "expired" && !mayRelease(session, b)) fail("stock.block_origin_forbidden", "blockId");
    const used = db.movements
      .filter(
        (m) =>
          m.unitId === data.unitId &&
          m.lot.id === data.lotId &&
          ["loss", "return_to_supplier", "reversal"].includes(m.kind) &&
          dateInUnit(session, m.recorded.at, data.unitId) === today(session, data.unitId),
      )
      .reduce((n, m) => n - m.onHandDelta, 0);
    const reason = data.note ?? C.STOCK_LOSS_REASON_LABELS[data.reason];
    // ADR-0038: o frasco informado (aberto, deste lote e desta unidade) ou, pelo motivo, o vencido mais antigo.
    const vial = data.openVialId
      ? (db.openVials.find(
          (v) => v.id === data.openVialId && v.unitId === data.unitId && v.lot.id === l.id && v.status === "open",
        ) ?? fail("validation_failed", "openVialId"))
      : data.reason === "opened_vial_expired"
        ? db.openVials
            .filter((v) => v.unitId === data.unitId && v.lot.id === l.id && vialExpired(v))
            .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id))[0]
        : undefined;
    const closeVial = () => {
      if (!vial) return;
      vial.status = "discarded";
      vial.closedAt = now();
      vial.closeReason = "loss";
    };
    if (used + data.doses > C.STOCK_LOSS_AUTO_LIMIT_DOSES) {
      const held = b ?? block(data.unitId, l, data.doses, "pending_loss", reason);
      const r = request("loss", data.unitId, reason, [line(l, data.doses, held.id)], { lossReason: data.reason });
      closeVial();
      return C.StockLossResultSchema.parse({ outcome: "pending_approval", movementId: null, request: r });
    }
    const m = post(db, session, {
      unitId: data.unitId,
      lot: l,
      kind: "loss",
      onHandDelta: -data.doses,
      blockedDelta: b ? -data.doses : 0,
      blockId: b?.id ?? null,
      reason: data.reason,
      note: data.note,
    });
    closeVial();
    return C.StockLossResultSchema.parse({ outcome: "posted", movementId: m.id, request: null });
  }
  return {
    // ADR-0045 (0.50.0): a central do estoque, calculada do mesmo estado.
    ...createStockCenterMock(session, db, supplies),
    // ADR-0045 etapa 2 (0.51.0): leitura do código, casamento da nota, códigos do fornecedor, reservas e saídas.
    ...createStockAutomationMock(session, db, supplies),
    ...createStockIntelligenceMock(session, db, supplies),
    // (ADR-0053; 0.67.0) O custo médio por apresentação e CNPJ, e o custo informado depois.
    ...createStockCostsMock(session, db),
    ...createStockConsumablesMock(session, db, supplies, tx),
    // (ADR-0061; 0.81.0) A conferência da nota em andamento.
    ...createReceiptDraftsMock(session, db, supplies, () => suppliesMockControls.latencyMs),
    // ADR-0045 etapa 4 (0.54.0): gestão sanitária (avaliação, descartes, central de perdas, rastreio e arquivos).
    ...createStockSanitaryMock(session, db, supplies, { blockView, loss }),
    // ADR-0045 etapa 5 (0.55.0): regras dos alertas, rotinas, resumo do dia, relatórios programados e histórico.
    ...createStockManagementMock(session, db, supplies),
    ...createStockInsightsMock(session, db, supplies),
    async summary(input) {
      await read();
      const q = parse(C.StockSummaryQuerySchema, input);
      inputUnit(q.unitId);
      return C.StockSummaryListSchema.parse({ items: summary(q.unitId) });
    },
    async balances(input) {
      await read();
      const q = parse(C.StockBalanceListQuerySchema, input);
      inputUnit(q.unitId);
      const rows = balances(db, session, q.unitId).filter(
        (b) =>
          (q.includeEmpty === "true" || b.onHand > 0) &&
          (!q.vaccineId || q.vaccineId === b.lot.product.vaccineId) &&
          (!q.productId || q.productId === b.lot.product.id) &&
          (q.expiringWithinDays === undefined || b.daysToExpiry <= q.expiringWithinDays),
      );
      const page = paginate(
        rows.map((b) => ({ ...b, id: b.lot.id })),
        q,
      );
      return C.StockBalancePageSchema.parse(page);
    },
    async networkSummary() {
      await read();
      await authorize(session, "stock.read", true);
      return C.StockNetworkSummaryListSchema.parse({
        items: supplies.vaccines
          .map((v) => {
            const units = session.units
              .filter((u) => {
                const row = summary(u.id).find((r) => r.vaccineId === v.id)!;
                return row.onHand > 0 || (row.minimumDoses ?? 0) > 0;
              })
              .map((u) => {
                const row = summary(u.id).find((r) => r.vaccineId === v.id)!;
                return {
                  unitId: u.id,
                  unitName: u.name,
                  onHand: row.onHand,
                  available: row.available,
                  blocked: row.blocked,
                  belowMinimum: row.belowMinimum,
                };
              });
            return {
              vaccineId: v.id,
              vaccineName: v.name,
              units,
              onHand: units.reduce((n, u) => n + u.onHand, 0),
              available: units.reduce((n, u) => n + u.available, 0),
              blocked: units.reduce((n, u) => n + u.blocked, 0),
            };
          })
          .filter((v) => v.units.length > 0),
      });
    },
    async movements(input) {
      await read();
      const q = parse(C.StockMovementListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockMovementPageSchema.parse(
        paginate(
          db.movements
            .filter(
              (m) =>
                visible(m.unitId, q.unitId) &&
                (!q.lotId || m.lot.id === q.lotId) &&
                (!q.kind || m.kind === q.kind) &&
                inPeriod(session, m.recorded.at, m.unitId, q),
            )
            .slice()
            .reverse()
            .map((m) => ({ ...m, lot: currentLot(m.lot) })),
          q,
        ),
      );
    },
    async receipts(input) {
      await read();
      const q = parse(C.StockReceiptListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockReceiptPageSchema.parse(
        paginate(
          db.receipts
            .filter(
              (r) =>
                visible(r.unitId, q.unitId) &&
                (!q.supplierId || q.supplierId === r.supplier.id) &&
                (q.withoutOrder === undefined || r.withoutOrder === (q.withoutOrder === "true")) &&
                inPeriod(session, r.received.at, r.unitId, q),
            )
            .slice()
            .reverse()
            .map((r) => ({
              ...r,
              invoiceNumber: r.invoice.number,
              invoiceTotal: hasAt(session, r.unitId, "stock.costs.read") ? r.invoice.total : null,
              doses: r.items.reduce((n, i) => n + i.doses, 0),
              itemCount: r.items.length,
              consumableCount: r.consumables.length,
            })),
          q,
        ),
      );
    },
    async receiptOptions(input) {
      await write("stock.receive");
      const q = parse(C.StockReceiptOptionsQuerySchema, input);
      if (!hasAt(session, q.unitId, "stock.receive") || !hasAt(session, q.unitId, "stock.read"))
        fail("validation_failed", "unitId");
      await read();
      const supplier = supplies.suppliers.find((s) => s.cnpj === q.issuerCnpj);
      const headOfficeUnit = headOfficeUnitOf(
        session,
        session.units.find((u) => u.id === q.unitId)!,
      );
      return C.StockReceiptOptionsSchema.parse({
        branchPurchase: headOfficeUnit === null ? null : { headOfficeUnit },
        ownNote: session.units.some((u) => u.legalEntityCnpj === q.issuerCnpj),
        supplier: supplier
          ? {
              id: supplier.id,
              name: supplier.tradeName ?? supplier.corporateName,
              cnpj: supplier.cnpj,
              status: supplier.status,
            }
          : null,
        orderItems:
          supplier?.status === "active"
            ? supplies.orders
                .filter(
                  (o) =>
                    o.unitId === q.unitId &&
                    o.supplier.id === supplier.id &&
                    C.RECEIVABLE_PURCHASE_ORDER_STATUSES.includes(o.status),
                )
                .flatMap((o) =>
                  o.items
                    .filter((i) => i.receivedDoses < i.doses)
                    .map((i) => ({
                      ...i,
                      packPrice: hasAt(session, q.unitId, "stock.costs.read") ? i.packPrice : null,
                      orderId: o.id,
                      orderNumber: o.number,
                      orderStatus: o.status,
                      expectedOn: o.expectedOn,
                      itemId: i.id,
                      pendingDoses: i.doses - i.receivedDoses,
                    })),
                )
            : [],
      });
    },
    async receipt(id) {
      await read();
      return receiptView(findReceipt(id));
    },
    async createReceipt(input, key) {
      await write("stock.receive");
      return tx(() =>
        replayable(db, "receipt", key, input, () => {
          const receipt = receive(db, supplies, session, input);
          endReceiptDraft(db, receipt.unitId, receipt.invoice.accessKey);
          return receiptView(receipt);
        }),
      );
    },
    async readReceiptDocument(file) {
      await write("stock.receive");
      if (!hasAt(session, session.activeUnitId, "stock.receive")) fail("validation_failed", "unitId");
      const problem = receiptDocumentFileProblem(file);
      if (problem) throw new ProblemError(problemFromCode("document.file_invalid", { detail: problem }));
      const content = new TextDecoder("latin1").decode(await file.arrayBuffer());
      return mockReceiptDocumentDraft(db, supplies, session, session.activeUnitId, content, today(session));
    },
    async storeNfe(file) {
      await read();
      return storeNfeMock(session, session.activeUnitId, file);
    },
    async receiptDocumentStatus() {
      await write("stock.receive");
      return C.DocumentReadingStatusSchema.parse({
        aiEnabled: true,
        ocrEnabled: false,
        monthlyLimit: 300,
        usedThisMonth: 0,
        estimatedCostUsd: "0.00",
      });
    },
    async requestReversal(id, input) {
      await write("stock.receive");
      const data = parse(C.StockReceiptReversalRequestSchema, input),
        r = findReceipt(id);
      unit(session, r.unitId, "stock.receive");
      return tx(() => {
        reversible(db, session, r);
        if (r.pendingRequestId) fail("stock.request_decided");
        const req = request(
          "receipt_reversal",
          r.unitId,
          data.reason,
          r.items.flatMap((i) => i.lots.map((v) => line(v.lot, v.doses))),
          {
            receiptId: r.id,
            consumables: r.consumables
              .filter((c) => c.accepted > 0)
              .map((c) => ({ consumable: c.consumable, quantity: c.accepted })),
          },
        );
        r.pendingRequestId = req.id;
        return req;
      });
    },
    async requestReturn(input) {
      await write("stock.receive");
      const data = parse(C.StockSupplierReturnRequestSchema, input);
      inputUnit(data.unitId, "stock.receive");
      return tx(() => {
        if (!supplies.suppliers.some((s) => s.id === data.supplierId)) fail("validation_failed", "supplierId");
        if (!data.receiptId && !hasAt(session, data.unitId, "suppliers.read")) fail("validation_failed", "receiptId");
        const receipt = data.receiptId ? findReceipt(data.receiptId) : null;
        if (receipt && (receipt.unitId !== data.unitId || receipt.supplier.id !== data.supplierId))
          fail("validation_failed", "receiptId");
        if (receipt?.pendingRequestId) fail("stock.request_decided");
        const lines = data.lines.map((v) => {
          const l = lot(db, v.lotId);
          source(data.unitId, l, v.doses, v.blockId);
          if (receipt && !receipt.items.some((i) => i.lots.some((x) => x.lot.id === l.id)))
            fail("validation_failed", "lines");
          return line(l, v.doses, v.blockId);
        });
        // Integração (contratos 0.4.4): o fornecedor da devolução vai no pedido, sem o contato.
        const supplier = supplies.suppliers.find((s) => s.id === data.supplierId)!;
        const r = request("supplier_return", data.unitId, data.reason, lines, {
          receiptId: data.receiptId,
          supplier: { id: supplier.id, name: supplier.tradeName ?? supplier.corporateName, cnpj: supplier.cnpj },
          returnInvoiceKey: data.returnInvoiceKey,
        });
        if (receipt) receipt.pendingRequestId = r.id;
        return r;
      });
    },
    async requestOpening(input) {
      await write("stock.receive");
      const data = parse(C.StockOpeningRequestSchema, input);
      inputUnit(data.unitId, "stock.receive");
      return tx(() => {
        assertOpeningAllowed(data.unitId);
        const lines = data.lines.map((v) => {
          if (!supplies.products.some((p) => p.id === v.productId)) fail("validation_failed", "lines");
          const existing = db.lots.find((l) => l.product.id === v.productId && l.lotNumber === v.lotNumber) ?? null;
          if (existing && existing.expiresOn !== v.expiresOn) fail("stock.lot_mismatch", "lines");
          return {
            lot: existing,
            productId: v.productId,
            lotNumber: v.lotNumber,
            expiresOn: v.expiresOn,
            doses: v.doses,
            blockId: null,
          };
        });
        // (0.57.0) Linhas com cadastro pendente: vacina ativa do catálogo; sem repetir a mesma linha.
        const seenPending = new Set<string>();
        const pendingLines = data.pendingLines.map((v, i) => {
          const vaccine =
            supplies.vaccines.find((x) => x.id === v.vaccineId && x.status === "active") ??
            fail("validation_failed", `pendingLines.${i}.vaccineId`);
          const key = [v.vaccineId, v.sourceDescription.toLowerCase(), v.legacyCode ?? "", v.lotNumber ?? ""].join("|");
          if (seenPending.has(key)) fail("validation_failed", `pendingLines.${i}.sourceDescription`);
          seenPending.add(key);
          return {
            vaccine: { id: vaccine.id, name: vaccine.name },
            sourceDescription: v.sourceDescription,
            legacyCode: v.legacyCode,
            lotNumber: v.lotNumber,
            expiresOn: v.expiresOn,
            doses: v.doses,
            pendingItemId: null,
          };
        });
        const r = request("opening", data.unitId, data.reason, lines, { pendingLines });
        db.openings[r.id] = data;
        return r;
      });
    },
    async requestExpiryCorrection(id, input) {
      await write("stock.receive");
      const data = parse(C.StockLotExpiryCorrectionRequestSchema, input),
        l = lot(db, id);
      const unitId = session.activeUnitId!;
      unit(session, unitId, "stock.receive");
      if (!db.movements.some((m) => m.lot.id === id && m.unitId === unitId)) fail("resource.not_found");
      return tx(() =>
        request(
          "lot_expiry_correction",
          unitId,
          data.reason,
          [line(l, Math.max(1, balance(db, session, unitId, l).onHand))],
          { newExpiresOn: data.expiresOn },
        ),
      );
    },
    async requests(input) {
      await read();
      const q = parse(C.StockRequestListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockRequestPageSchema.parse(
        paginate(
          db.requests
            .filter(
              (r) =>
                visible(r.unitId, q.unitId) && (!q.kind || q.kind === r.kind) && (!q.status || q.status === r.status),
            )
            .map(requestView)
            .filter((r) => q.awaitingMyDecision !== "true" || r.canDecide)
            .reverse(),
          q,
        ),
      );
    },
    async approveRequest(id, input) {
      await write("stock.adjust");
      const data = parse(C.StockRequestDecisionRequestSchema, input),
        r = findRequest(id);
      unit(session, r.unitId, "stock.adjust");
      return tx(() => {
        if (r.status !== "pending") fail("stock.request_decided");
        if (r.requested.userId === session.user.id) fail("stock.self_approval");
        if (!canReviewCost(r)) fail("access.forbidden");
        if (r.kind === "receipt_reversal") {
          const receipt = findReceipt(r.receiptId!);
          reversible(db, session, receipt);
          const entries = db.movements.filter((m) => m.kind === "entry" && m.receiptId === receipt.id);
          for (const entry of entries) {
            let remaining = entry.onHandDelta;
            for (const b of db.blocks.filter(
              (b) => b.receiptId === receipt.id && b.lot.id === entry.lot.id && b.dosesRemaining > 0,
            )) {
              const doses = Math.min(remaining, b.dosesRemaining);
              if (!doses) continue;
              post(db, session, {
                unitId: r.unitId,
                lot: entry.lot,
                kind: "reversal",
                onHandDelta: -doses,
                blockedDelta: -doses,
                blockId: b.id,
                receiptId: receipt.id,
                requestId: r.id,
                reversesId: entry.id,
                reason: r.reason,
              });
              remaining -= doses;
            }
            if (remaining)
              post(db, session, {
                unitId: r.unitId,
                lot: entry.lot,
                kind: "reversal",
                onHandDelta: -remaining,
                receiptId: receipt.id,
                requestId: r.id,
                reversesId: entry.id,
                reason: r.reason,
              });
          }
          for (const m of db.consumableMovements.filter((m) => m.kind === "entry" && m.receipt?.id === receipt.id))
            postConsumable(db, supplies, session, {
              unitId: r.unitId,
              consumableId: m.consumableId,
              kind: "reversal",
              quantity: -m.quantity,
              reason: r.reason,
              reversesId: m.id,
            });
          receipt.reversed = { ...stamp(session), reason: r.reason };
          for (const i of receipt.items)
            if (i.orderItemId) {
              const o = supplies.orders.find((o) => o.items.some((oi) => oi.id === i.orderItemId))!;
              o.items.find((oi) => oi.id === i.orderItemId)!.receivedDoses -= i.doses;
              if (o.status !== "closed")
                o.status = o.items.some((oi) => oi.receivedDoses > 0)
                  ? "partially_received"
                  : o.sent
                    ? "sent"
                    : "approved";
              o.version++;
              o.updatedAt = now();
            }
        } else if (r.kind === "loss" || r.kind === "supplier_return")
          r.lines.forEach((l) => remove(r, l, r.kind === "loss" ? "loss" : "return_to_supplier"));
        else if (r.kind === "opening") {
          assertOpeningAllowed(r.unitId);
          const opening = C.StockOpeningRequestSchema.parse(db.openings[r.id]!);
          for (const v of opening.lines) postOpeningLine(r, v, null);
          // (0.57.0) Cada linha pendente vira um registro (não é lote) com a entrada no razão dele.
          opening.pendingLines.forEach((v, i) => {
            const item: MockPendingItem = {
              id: stockId(db),
              unitId: r.unitId,
              unitName: r.unitName,
              vaccineId: v.vaccineId,
              vaccineName: r.pendingLines[i]!.vaccine.name,
              sourceDescription: v.sourceDescription,
              legacyCode: v.legacyCode,
              lotNumber: v.lotNumber,
              expiresOn: v.expiresOn,
              unitCostPerDose: v.unitCostPerDose,
              dosesInitial: v.doses,
              dosesRemaining: 0,
              openingRequestId: r.id,
              registered: stamp(session),
              completedAt: null,
            };
            db.pendingItems.push(item);
            postPending(db, session, item, {
              kind: "opening",
              dosesDelta: v.doses,
              lotId: null,
              requestId: r.id,
              inventoryId: null,
            });
            r.pendingLines[i]!.pendingItemId = item.id;
          });
        } else if (r.kind === "pending_completion") {
          // (0.57.0) As doses passam do registro pendente para o lote real (entrada `opening` com o pedido).
          const item = db.pendingItems.find((i) => i.id === r.pendingItem!.id)!;
          const total = r.lines.reduce((sum, v) => sum + v.doses, 0);
          if (item.dosesRemaining === 0) fail("stock.pending_item_closed");
          if (total > item.dosesRemaining) fail("stock.pending_doses_exceeded");
          const pending = db.openings[r.id];
          if (
            r.pendingItem!.dosesRemaining !== item.dosesRemaining ||
            (pending?.expectedMovementCount !== undefined && pending.expectedMovementCount !== movementCount(item.id))
          )
            fail("resource.version_conflict");
          for (const [index, v] of r.lines.entries()) {
            if (
              v.documentedCost &&
              db.lots.some((lot) => lot.product.id === v.productId && lot.lotNumber === v.lotNumber)
            )
              fail("resource.version_conflict");
            const l = postOpeningLine(r, pending?.lines?.[index] ?? v, today(session, r.unitId));
            postPending(db, session, item, {
              kind: "completion",
              dosesDelta: -v.doses,
              lotId: l.id,
              requestId: r.id,
              inventoryId: null,
            });
          }
        } else if (r.kind === "lot_expiry_correction") {
          const l = lot(db, r.lines[0]!.lot!.id);
          if (recallFor(db, l)) fail("stock.lot_recalled");
          const holders = new Set(db.movements.filter((m) => m.lot.id === l.id).map((m) => m.unitId));
          if ([...holders].some((id) => balance(db, session, id, l).onHand > 0 && !hasAt(session, id, "stock.adjust")))
            throw new ProblemError(
              problemFromCode("access.forbidden", {
                detail:
                  "O lote tem saldo em unidades em que você não aprova ajustes: a correção vale para a rede inteira.",
              }),
            );
          l.expiresOn = r.newExpiresOn!;
          // Todas as respostas projetam a referência pela fonte canônica db.lots.
        }
        r.status = "approved";
        r.decided = { ...stamp(session), reason: data.reason ?? "Aprovado" };
        if (r.receiptId) findReceipt(r.receiptId).pendingRequestId = null;
        return requestView(r);
      });
    },
    async rejectRequest(id, input) {
      await write("stock.adjust");
      const data = parse(C.StockRequestRejectRequestSchema, input),
        r = findRequest(id);
      unit(session, r.unitId, "stock.adjust");
      return tx(() => {
        if (r.status !== "pending") fail("stock.request_decided");
        if (r.requested.userId === session.user.id) fail("stock.self_approval");
        if (!canReviewCost(r)) fail("access.forbidden");
        if (r.kind === "loss")
          for (const v of r.lines) {
            const b = db.blocks.find((b) => b.id === v.blockId)!;
            if (b.origin === "pending_loss" && b.dosesRemaining > 0) {
              const l = lot(db, b.lot.id);
              const recall = recallFor(db, l);
              if (balance(db, session, b.unitId, l).expired) {
                // (ADR-0045 etapa 2, erro 6) Como a API: o vencido nunca volta ao disponível; as doses passam a um
                // bloqueio "vencido, aguardando descarte" (ou ao do recolhimento), sem liberar nada.
                const held = newBlock(
                  db,
                  session,
                  b.unitId,
                  l,
                  v.doses,
                  recall ? "recall" : "expired",
                  recall ? recall.reason : "Lote vencido: a perda foi recusada; as doses aguardam o descarte",
                  { recallId: recall?.id },
                );
                moveBlock(db, session, b, held, v.doses, { reason: held.reason, requestId: r.id });
              } else if (recall) {
                post(db, session, {
                  unitId: b.unitId,
                  lot: l,
                  kind: "unblock",
                  onHandDelta: 0,
                  blockedDelta: -v.doses,
                  blockId: b.id,
                  requestId: r.id,
                  reason: data.reason,
                });
                block(b.unitId, l, v.doses, "recall", recall.reason, { recallId: recall.id });
              } else
                post(db, session, {
                  unitId: b.unitId,
                  lot: l,
                  kind: "unblock",
                  onHandDelta: 0,
                  blockedDelta: -v.doses,
                  blockId: b.id,
                  requestId: r.id,
                  reason: data.reason,
                });
            }
          }
        r.status = "rejected";
        r.decided = { ...stamp(session), reason: data.reason };
        if (r.receiptId) findReceipt(r.receiptId).pendingRequestId = null;
        return requestView(r);
      });
    },
    async recordLoss(input) {
      await write("stock.loss");
      const data = parse(C.StockLossCreateRequestSchema, input);
      inputUnit(data.unitId, "stock.loss");
      return tx(() => loss(data, { evaluation: false }));
    },
    async blocks(input) {
      await read();
      const q = parse(C.StockBlockListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockBlockPageSchema.parse(
        paginate(
          db.blocks
            .filter(
              (b) =>
                visible(b.unitId, q.unitId) &&
                (!q.lotId || b.lot.id === q.lotId) &&
                (!q.origin || b.origin === q.origin) &&
                (q.active === undefined || b.dosesRemaining > 0 === (q.active === "true")),
            )
            .map(blockView),
          q,
        ),
      );
    },
    async createBlock(input) {
      const data = parse(C.StockBlockCreateRequestSchema, input);
      // ADR-0045 etapa 4: bloquear é fácil. Quem bloqueia (`stock.block`) põe em quarentena (ou marca a excursão) na
      // hora; quem libera pela qualidade também bloqueia. Liberar é só pela avaliação técnica.
      const permission: C.PermissionCode =
        data.origin === "manual" || !hasAt(session, data.unitId, "stock.quality.release")
          ? "stock.block"
          : "stock.quality.release";
      await write(permission);
      const u = inputUnit(data.unitId, permission);
      return tx(() => {
        const l = lot(db, data.lotId);
        const equipmentId = data.equipmentId ?? null,
          readingId = data.readingId ?? null;
        if (equipmentId && !db.equipments.some((e) => e.id === equipmentId && e.unitId === u.id))
          fail("validation_failed", "equipmentId");
        if (readingId && !db.readings.some((r) => r.id === readingId && r.equipmentId === equipmentId))
          fail("validation_failed", "readingId");
        // M07a (regra 7): o bloqueio prevalece sobre a reserva da agenda: solta as reservas que faltam para caber
        // (as de horário mais distante primeiro) e tenta outro lote pelo FEFO para cada uma.
        const before = balance(db, session, u.id, l);
        const short = Math.min(before.reserved, data.doses - (before.onHand - before.reserved - before.blocked));
        const released =
          short > 0
            ? db.reservations
                .filter((r) => r.unitId === u.id && r.lotId === l.id)
                .sort((a, b) => b.startsAt.localeCompare(a.startsAt) || b.id.localeCompare(a.id))
                .slice(0, short)
            : [];
        for (const r of released) {
          post(db, session, { unitId: u.id, lot: l, kind: "release", onHandDelta: 0, reservedDelta: -1 });
          db.reservations.splice(db.reservations.indexOf(r), 1);
        }
        const created = block(u.id, l, data.doses, data.origin, data.reason, {
          quarantineReason: data.origin === "quarantine" ? data.quarantineReason : null,
          equipmentId,
          readingId,
        });
        for (const r of released) {
          const next = balances(db, session, u.id).find(
            (b) =>
              b.lot.id !== l.id &&
              b.lot.product.vaccineId === r.vaccineId &&
              b.available > 0 &&
              !b.recallActive &&
              b.lot.expiresOn >= dateInUnit(session, r.startsAt, u.id),
          );
          if (next) {
            post(db, session, { unitId: u.id, lot: next.lot, kind: "reserve", onHandDelta: 0, reservedDelta: 1 });
            db.reservations.push({ ...r, lotId: next.lot.id });
          }
          db.blockItems.push({
            blockId: created.id,
            itemId: r.id,
            appointmentId: r.appointmentId,
            startsAt: r.startsAt,
            appointmentStatus: r.appointmentStatus,
            vaccineName: supplies.vaccines.find((v) => v.id === r.vaccineId)?.name ?? l.product.vaccineName,
            patientName: r.patientName,
          });
        }
        return blockView(created);
      });
    },
    async releaseBlock(id, input) {
      await read();
      const data = parse(C.StockBlockReleaseRequestSchema, input),
        b = db.blocks.find((b) => b.id === id) ?? fail("resource.not_found");
      unit(session, b.unitId);
      return tx(() => {
        const l = lot(db, b.lot.id);
        // Como a API: a permissão da origem, a avaliação técnica (ADR-0045 etapa 4), o saldo e o recolhimento.
        const code = C.STOCK_BLOCK_RELEASE_PERMISSION[b.origin] as C.PermissionCode | null;
        if (
          code === null ||
          !(b.origin === "recall" ? session.networkPermissions.includes(code) : hasAt(session, b.unitId, code))
        )
          fail("stock.block_origin_forbidden");
        if (C.isEvaluatedBlockOrigin(b.origin)) fail("stock.evaluation_required");
        // As doses de um pedido pendente sobre o bloqueio ficam nele até a decisão (como a API).
        if (b.ended || data.doses > b.dosesRemaining - committedOn(db, b.id))
          fail("stock.insufficient_available", "doses");
        if (recallFor(db, l)) fail("stock.lot_recalled");
        post(db, session, {
          unitId: b.unitId,
          lot: l,
          kind: "unblock",
          onHandDelta: 0,
          blockedDelta: -data.doses,
          blockId: id,
          reason: data.note,
        });
        return blockView(b);
      });
    },
    async recalls(input) {
      await read();
      const q = parse(C.StockRecallListQuerySchema, input);
      return C.StockRecallPageSchema.parse(
        paginate(
          db.recalls
            .filter((r) => q.active === undefined || r.active === (q.active === "true"))
            .map((r) => ({
              ...r,
              affectedBalances: new Set(
                db.blocks.filter((b) => b.recallId === r.id && b.dosesRemaining).map((b) => `${b.unitId}:${b.lot.id}`),
              ).size,
            })),
          q,
        ),
      );
    },
    async createRecall(input) {
      await write("stock.recall.manage", true);
      const data = parse(C.StockRecallCreateRequestSchema, input);
      return tx(() => {
        if (
          db.recalls.some(
            (r) =>
              r.active &&
              r.lotNumber === data.lotNumber &&
              ((data.vaccineId && r.vaccineId === data.vaccineId) ||
                (data.manufacturer &&
                  r.manufacturer?.toLocaleLowerCase("pt-BR") === data.manufacturer.toLocaleLowerCase("pt-BR"))),
          )
        )
          throw new ProblemError(
            problemFromCode("validation_failed", {
              errors: [{ path: "lotNumber", message: "Já há um recolhimento ativo deste lote" }],
            }),
          );
        const r = C.StockRecallSchema.parse({
          ...data,
          id: stockId(db),
          vaccineName: data.vaccineId
            ? (supplies.vaccines.find((v) => v.id === data.vaccineId)?.name ?? fail("validation_failed", "vaccineId"))
            : null,
          active: true,
          affectedBalances: 0,
          created: stamp(session),
          ended: null,
        });
        db.recalls.push(r);
        for (const l of db.lots.filter(
          (l) =>
            l.lotNumber === r.lotNumber &&
            (l.product.vaccineId === r.vaccineId ||
              l.product.manufacturer.toLocaleLowerCase("pt-BR") === r.manufacturer?.toLocaleLowerCase("pt-BR")),
        )) {
          for (const unitId of new Set(db.movements.filter((m) => m.lot.id === l.id).map((m) => m.unitId))) {
            const b = balance(db, session, unitId, l),
              doses = b.onHand - b.blocked - b.reserved;
            if (doses) {
              block(unitId, l, doses, "recall", r.reason, { recallId: r.id });
              r.affectedBalances++;
            }
          }
        }
        return r;
      });
    },
    async endRecall(id, input) {
      await write("stock.recall.manage", true);
      const data = parse(C.StockRecallEndRequestSchema, input),
        r = db.recalls.find((r) => r.id === id) ?? fail("resource.not_found");
      return tx(() => {
        if (!r.active) fail("stock.request_decided");
        r.active = false;
        r.ended = { ...stamp(session), reason: data.reason };
        for (const b of db.blocks.filter((b) => b.recallId === id && b.dosesRemaining > 0)) {
          const l = lot(db, b.lot.id);
          if (balance(db, session, b.unitId, l).expired) continue;
          const doses = b.dosesRemaining;
          post(db, session, {
            unitId: b.unitId,
            lot: l,
            kind: "unblock",
            onHandDelta: 0,
            blockedDelta: -doses,
            blockId: b.id,
            reason: data.reason,
          });
          const other = recallFor(db, l);
          const receipt = db.receipts.find((r) => r.id === b.receiptId);
          const origin = other
            ? "recall"
            : receipt?.arrivalOutOfRange
              ? "arrival_temperature"
              : receipt?.quarantine
                ? "quarantine"
                : null;
          if (origin) {
            const held = newBlock(
              db,
              session,
              b.unitId,
              l,
              doses,
              origin,
              other?.reason ?? C.STOCK_BLOCK_ORIGIN_LABELS[origin],
              { recallId: other?.id, receiptId: b.receiptId ?? undefined },
            );
            post(db, session, {
              unitId: b.unitId,
              lot: l,
              kind: "block",
              onHandDelta: 0,
              blockedDelta: doses,
              blockId: held.id,
              reason: data.reason,
            });
          }
        }
        return C.StockRecallSchema.parse(r);
      });
    },
    async inventories(input) {
      await read();
      const q = parse(C.StockInventoryListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockInventoryPageSchema.parse(
        paginate(
          db.inventories
            .filter(
              (r) =>
                visible(r.unitId, q.unitId) &&
                (!q.status || r.status === q.status) &&
                (!q.scope || r.scope === q.scope),
            )
            .map(inventoryView),
          q,
        ),
      );
    },
    async inventory(id) {
      await read();
      return inventoryView(findInventory(id));
    },
    async openInventory(input) {
      await write("stock.count");
      const data = parse(C.StockInventoryCreateRequestSchema, input),
        u = inputUnit(data.unitId, "stock.count");
      return tx(() => {
        if (db.inventories.some((i) => i.unitId === u.id && ["open", "submitted"].includes(i.status)))
          fail("stock.inventory_open");
        const r: C.StockInventory = {
          id: stockId(db),
          unitId: u.id,
          unitName: u.name,
          status: "open",
          scope: data.scope,
          day: today(session, u.id),
          dayLots: [],
          counts: [],
          uncountedLots: 0,
          pendingCounts: [],
          uncountedPendingItems: 0,
          opened: stamp(session),
          submitted: null,
          approved: null,
          cancelled: null,
          canApprove: false,
          version: 1,
        };
        db.inventories.push(r);
        return inventoryView(r);
      });
    },
    async saveCounts(id, input) {
      await write("stock.count");
      const data = parse(C.StockInventoryCountsRequestSchema, input),
        r = findInventory(id);
      inputUnit(r.unitId, "stock.count");
      version(r, data);
      return tx(() => {
        if (r.status !== "open") fail("stock.request_decided");
        const seen = new Set<string>();
        for (const [index, c] of data.counts.entries()) {
          if ("pendingItemId" in c) {
            // (0.57.0) Contagem de um cadastro pendente da unidade; o esperado são as doses restantes.
            const item =
              db.pendingItems.find((i) => i.id === c.pendingItemId && i.unitId === r.unitId) ??
              fail("validation_failed", `counts.${index}.pendingItemId`);
            if (item.dosesRemaining === 0) fail("stock.pending_item_closed");
            if (seen.has(item.id)) fail("validation_failed", "counts");
            seen.add(item.id);
            const old = r.pendingCounts.findIndex((v) => v.pendingItem.id === item.id);
            const count = {
              id: old >= 0 ? r.pendingCounts[old]!.id : stockId(db),
              pendingItem: {
                id: item.id,
                vaccineName: item.vaccineName,
                sourceDescription: item.sourceDescription,
                legacyCode: item.legacyCode,
                lotNumber: item.lotNumber,
                expiresOn: item.expiresOn,
              },
              countedDoses: c.countedDoses,
              expectedDoses: item.dosesRemaining,
              difference: c.countedDoses - item.dosesRemaining,
              counted: stamp(session),
            };
            if (old >= 0) r.pendingCounts[old] = count;
            else r.pendingCounts.push(count);
            continue;
          }
          const l =
            "lotId" in c
              ? lot(db, c.lotId)
              : (() => {
                  const existing = db.lots.find(
                    (l) => l.product.id === c.newLot.productId && l.lotNumber === c.newLot.lotNumber,
                  );
                  if (existing) {
                    if (existing.expiresOn !== c.newLot.expiresOn) fail("stock.lot_mismatch", "counts");
                    return existing;
                  }
                  const p =
                    supplies.products.find((p) => p.id === c.newLot.productId) ?? fail("validation_failed", "counts");
                  const previous = r.counts.find(
                    (v) => v.lot.product.id === p.id && v.lot.lotNumber === c.newLot.lotNumber,
                  );
                  return C.StockLotRefSchema.parse({
                    id: previous?.lot.id ?? stockId(db),
                    ...c.newLot,
                    manufacturedOn: null,
                    product: p,
                  });
                })();
          if (seen.has(l.id)) fail("validation_failed", "counts");
          seen.add(l.id);
          const expectedDoses = balance(db, session, r.unitId, l).onHand;
          const old = r.counts.findIndex((v) => v.lot.id === l.id);
          const count = {
            id: old >= 0 ? r.counts[old]!.id : stockId(db),
            lot: l,
            countedDoses: c.countedDoses,
            expectedDoses,
            difference: c.countedDoses - expectedDoses,
            foundLot: "newLot" in c,
            counted: stamp(session),
            dayApplications: null,
          };
          if (old >= 0) r.counts[old] = count;
          else r.counts.push(count);
        }
        db.counters[r.id] = [...new Set([...(db.counters[r.id] ?? []), session.user.id])];
        r.version++;
        return inventoryView(r);
      });
    },
    async submitInventory(id, input) {
      await write("stock.count");
      const r = findInventory(id);
      inputUnit(r.unitId, "stock.count");
      version(r, input);
      return tx(() => {
        if (r.status !== "open") fail("stock.request_decided");
        // ADR-0038: a conferência do dia exige os lotes do dia e fecha sozinha quando tudo bate.
        if (r.scope === "daily") {
          const missing = dayLotsOf(r).filter((id) => !r.counts.some((c) => c.lot.id === id)).length;
          if (missing || !r.counts.length)
            throw new ProblemError(
              problemFromCode("stock.daily_check_incomplete", {
                detail: missing
                  ? `Falta contar ${missing} ${missing === 1 ? "lote" : "lotes"} do dia.`
                  : "Conte ao menos um lote.",
              }),
            );
        }
        r.status =
          r.scope === "daily" &&
          r.counts.every((c) => c.difference === 0) &&
          r.pendingCounts.every((c) => c.difference === 0)
            ? "closed"
            : "submitted";
        r.submitted = stamp(session);
        r.version++;
        return inventoryView(r);
      });
    },
    async approveInventory(id, input) {
      await write("stock.adjust");
      const r = findInventory(id);
      unit(session, r.unitId, "stock.adjust");
      version(r, input);
      return tx(() => {
        if (r.status !== "submitted") fail("stock.request_decided");
        if ((db.counters[r.id] ?? r.counts.map((c) => c.counted.userId)).includes(session.user.id))
          fail("stock.self_approval");
        for (const c of r.counts) {
          const delta = c.difference!;
          if (!delta) continue;
          const l = c.foundLot
              ? ensureLot(db, supplies, {
                  productId: c.lot.product.id,
                  lotNumber: c.lot.lotNumber,
                  expiresOn: c.lot.expiresOn,
                })
              : lot(db, c.lot.id),
            recall = delta > 0 ? recallFor(db, l) : null;
          if (delta < 0) {
            const current = balance(db, session, r.unitId, l);
            let left = -delta;
            const take = (doses: number, blockId: string | null) => {
              if (!doses) return;
              post(db, session, {
                unitId: r.unitId,
                lot: l,
                kind: "adjust_out",
                onHandDelta: -doses,
                blockedDelta: blockId ? -doses : 0,
                blockId,
                inventoryId: id,
                reason: "Inventário",
              });
              left -= doses;
            };
            take(Math.min(left, current.onHand - current.reserved - current.blocked), null);
            const held = db.blocks
              .filter((b) => b.unitId === r.unitId && b.lot.id === l.id && !b.ended && b.dosesRemaining > 0)
              .sort((a, b) => a.created.at.localeCompare(b.created.at) || a.id.localeCompare(b.id));
            for (const b of held) take(Math.min(left, b.dosesRemaining), b.id);
            if (left) take(left, null);
            continue;
          }
          const b = recall
            ? newBlock(db, session, r.unitId, l, delta, "recall", recall.reason, { recallId: recall.id })
            : null;
          post(db, session, {
            unitId: r.unitId,
            lot: l,
            kind: delta > 0 ? "adjust_in" : "adjust_out",
            onHandDelta: delta,
            blockedDelta: b ? delta : 0,
            blockId: b?.id ?? null,
            inventoryId: id,
            reason: "Inventário",
          });
        }
        // (0.57.0) A diferença do cadastro pendente vai para o razão dele (contar zero encerra o pendente).
        for (const c of [...r.pendingCounts].sort((a, b) => a.pendingItem.id.localeCompare(b.pendingItem.id))) {
          if (!c.difference) continue;
          const item = db.pendingItems.find((i) => i.id === c.pendingItem.id)!;
          postPending(db, session, item, {
            kind: "inventory",
            dosesDelta: c.difference,
            lotId: null,
            requestId: null,
            inventoryId: id,
          });
        }
        // ADR-0038: os frascos vencidos dos lotes contados saem; a contagem já acertou o físico.
        for (const v of db.openVials)
          if (v.unitId === r.unitId && vialExpired(v) && r.counts.some((c) => c.lot.id === v.lot.id)) {
            v.status = "discarded";
            v.closedAt = now();
            v.closeReason = "inventory";
          }
        r.status = "approved";
        r.approved = stamp(session);
        r.version++;
        return inventoryView(r);
      });
    },
    // --- (0.57.0) Cadastro pendente do saldo inicial ---
    async pendingItems(input) {
      await read();
      const q = parse(C.StockPendingItemListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      const withoutCost = q.withoutCost === "true";
      if (
        withoutCost &&
        session.units.some((u) => visible(u.id, q.unitId) && !hasAt(session, u.id, "stock.costs.read"))
      )
        fail("access.forbidden");
      const rows = db.pendingItems
        .filter(
          (i) =>
            visible(i.unitId, q.unitId) &&
            (!q.vaccineId || i.vaccineId === q.vaccineId) &&
            (!withoutCost || i.unitCostPerDose === null) &&
            (q.status === "open" ? i.dosesRemaining > 0 : i.dosesRemaining === 0),
        )
        .reverse();
      return C.StockPendingItemPageSchema.parse({
        ...paginate(rows.map(pendingView), q),
        totalDosesRemaining: rows.reduce((sum, i) => sum + i.dosesRemaining, 0),
      });
    },
    async pendingItem(id) {
      await read();
      const i = findPending(id);
      return C.StockPendingItemDetailSchema.parse({
        ...pendingView(i),
        movements: db.pendingMovements
          .filter((m) => m.itemId === i.id)
          .map((m) => ({
            id: m.id,
            kind: m.kind,
            dosesDelta: m.dosesDelta,
            lot: m.lotId ? currentLot(lot(db, m.lotId)) : null,
            requestId: m.requestId,
            inventoryId: m.inventoryId,
            recorded: m.recorded,
          })),
      });
    },
    async requestPendingCompletion(id, input) {
      await write("stock.receive");
      const data = parse(C.StockPendingCompletionRequestSchema, input),
        item = findPending(id);
      unit(session, item.unitId, "stock.receive");
      return tx(() => {
        if (item.dosesRemaining === 0) fail("stock.pending_item_closed");
        if (
          db.requests.some(
            (r) => r.kind === "pending_completion" && r.status === "pending" && r.pendingItem?.id === item.id,
          )
        )
          fail("stock.pending_completion_open");
        if (data.lines.reduce((sum, v) => sum + v.doses, 0) > item.dosesRemaining)
          fail("stock.pending_doses_exceeded", "lines");
        const count = movementCount(item.id);
        if (
          (data.expectedDosesRemaining !== undefined && data.expectedDosesRemaining !== item.dosesRemaining) ||
          (data.expectedMovementCount !== undefined && data.expectedMovementCount !== count)
        )
          fail("resource.version_conflict");
        if (data.lines.some((v) => v.documentedCost) && !hasAt(session, item.unitId, "stock.costs.read"))
          fail("access.forbidden");
        const lines = data.lines.map((v, i) => {
          const p =
            supplies.products.find((p) => p.id === v.productId && p.vaccineId === item.vaccineId) ??
            fail("validation_failed", `lines.${i}.productId`);
          const number = C.normalizeLotNumber(v.lotNumber);
          const existing = db.lots.find((l) => l.product.id === p.id && l.lotNumber === number) ?? null;
          if (existing && existing.expiresOn !== v.expiresOn) fail("stock.lot_mismatch", `lines.${i}.expiresOn`);
          if (v.documentedCost && (existing || item.unitCostPerDose !== null))
            fail("validation_failed", `lines.${i}.documentedCost.unitCostPerDose`);
          return {
            ...(v.documentedCost
              ? {
                  documentedCost: {
                    reference: v.documentedCost.reference,
                    unitCostPerDose: C.ticksToUnitPrice(C.unitPriceToTicks(v.documentedCost.unitCostPerDose)),
                  },
                }
              : {}),
            lot: existing,
            productId: p.id,
            lotNumber: number,
            expiresOn: v.expiresOn,
            doses: v.doses,
            blockId: null,
          };
        });
        const r = request("pending_completion", item.unitId, data.reason, lines, {
          pendingItem: {
            id: item.id,
            vaccineName: item.vaccineName,
            sourceDescription: item.sourceDescription,
            legacyCode: item.legacyCode,
            dosesRemaining: item.dosesRemaining,
          },
        });
        db.openings[r.id] = {
          unitId: item.unitId,
          reason: data.reason,
          expectedMovementCount: count,
          lines: data.lines.map(({ documentedCost, ...line }) => ({
            ...line,
            unitCostPerDose: item.unitCostPerDose ?? documentedCost?.unitCostPerDose ?? null,
          })),
        };
        return r;
      });
    },
    async cancelInventory(id, input) {
      await read();
      if (!session.permissions.some((p) => p === "stock.count" || p === "stock.adjust")) fail("access.forbidden");
      const data = parse(C.StockInventoryCancelRequestSchema, input),
        r = findInventory(id);
      if (!hasAt(session, r.unitId, "stock.count") && !hasAt(session, r.unitId, "stock.adjust"))
        fail("validation_failed", "unitId");
      version(r, data);
      return tx(() => {
        if (!["open", "submitted"].includes(r.status)) fail("stock.request_decided");
        // ADR-0038: a contagem enviada só é cancelada por quem aprova e não contou.
        if (r.status === "submitted") {
          if (!hasAt(session, r.unitId, "stock.adjust")) fail("access.forbidden");
          if (counterIds(r).includes(session.user.id)) fail("stock.self_approval");
        }
        r.status = "cancelled";
        r.cancelled = { ...stamp(session), reason: data.reason };
        r.version++;
        return inventoryView(r);
      });
    },
    async openVials(input) {
      await read();
      const q = parse(C.StockOpenVialListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      return C.StockOpenVialPageSchema.parse(
        paginate(
          db.openVials
            .filter((v) => visible(v.unitId, q.unitId) && v.status === q.status)
            .sort((a, b) => b.id.localeCompare(a.id))
            .map(openVialView),
          q,
        ),
      );
    },
    async minimums(input) {
      await read();
      const q = parse(C.StockSummaryQuerySchema, input);
      inputUnit(q.unitId);
      return C.StockMinimumListSchema.parse({
        items: supplies.vaccines.map((v) => ({
          vaccineId: v.id,
          vaccineName: v.name,
          minDoses: db.minimums[q.unitId]?.find((m) => m.vaccineId === v.id)?.minDoses ?? null,
          idealDoses: db.minimums[q.unitId]?.find((m) => m.vaccineId === v.id)?.idealDoses ?? null,
          maxDoses: db.minimums[q.unitId]?.find((m) => m.vaccineId === v.id)?.maxDoses ?? null,
        })),
      });
    },
    async updateMinimums(input) {
      await write("stock.settings.manage");
      const data = parse(C.StockMinimumsUpdateRequestSchema, input);
      inputUnit(data.unitId, "stock.settings.manage");
      return tx(() => {
        const items = data.minimums.map((m) => ({
          ...m,
          vaccineName:
            supplies.vaccines.find((v) => v.id === m.vaccineId)?.name ?? fail("validation_failed", "minimums"),
        }));
        db.minimums[data.unitId] = items;
        return C.StockMinimumListSchema.parse({ items });
      });
    },
    async alerts(input) {
      await read();
      const q = parse(C.StockAlertListQuerySchema, input),
        items: C.StockAlert[] = [];
      if (q.unitId) inputUnit(q.unitId);
      function add(
        kind: C.StockAlertKind,
        entityType: C.StockAlert["entityType"],
        entityId: string,
        unitId: string | null,
        severity: C.StockAlert["severity"] = "warning",
        dueOn: string | null = null,
        message = C.STOCK_ALERT_KIND_LABELS[kind],
      ) {
        // (0.55.0) A prioridade acompanha a gravidade do exemplo; a chave separa unidade e registro.
        const priority: C.StockAlertPriority =
          severity === "critical" ? "critical" : severity === "info" ? "info" : "high";
        const key = C.stockAlertKeyOf(kind, unitId, entityId);
        if (items.some((a) => a.key === key)) return;
        items.push({
          kind,
          severity,
          priority,
          key,
          entityType,
          entityId,
          ...(entityType === "vaccine" ? { vaccineId: entityId } : {}),
          unitId,
          unitName: session.units.find((u) => u.id === unitId)?.name ?? null,
          dueOn,
          message,
        });
      }
      for (const u of session.units.filter((u) => visible(u.id, q.unitId))) {
        for (const b of balances(db, session, u.id)) {
          const owned = db.blocks
            .filter((v) => v.unitId === u.id && v.lot.id === b.lot.id)
            .reduce((n, v) => n + v.dosesRemaining, 0);
          if (owned !== b.blocked) add("ledger_divergence", "balance", b.lot.id, u.id, "critical");
          if (!b.onHand) continue;
          if (b.expired) add("lot_expired_with_balance", "lot", b.lot.id, u.id, "critical", b.lot.expiresOn);
          else if (b.daysToExpiry <= 90) add("lot_expiring", "lot", b.lot.id, u.id, "warning", b.lot.expiresOn);
          if (b.recallActive) add("recall_active", "lot", b.lot.id, u.id, "critical");
        }
        // (0.57.0) "Cadastro pendente": crítico e travado, por unidade e vacina, até completar; e o razão do pendente.
        for (const [vaccineId, p] of pendingByVaccine(db, u.id))
          add(
            "registration_pending",
            "vaccine",
            vaccineId,
            u.id,
            "critical",
            null,
            `${p.vaccineName}: ${String(p.doses)} ${p.doses === 1 ? "dose" : "doses"} com cadastro pendente, bloqueadas até completar a apresentação, o lote e a validade`,
          );
        for (const i of db.pendingItems.filter((i) => i.unitId === u.id))
          if (
            i.dosesRemaining !==
            db.pendingMovements.filter((m) => m.itemId === i.id).reduce((n, m) => n + m.dosesDelta, 0)
          )
            add("ledger_divergence", "stock_pending_item", i.id, u.id, "critical");
        for (const v of summary(u.id).filter((v) => v.belowMinimum)) add("below_minimum", "vaccine", v.vaccineId, u.id);
        for (const r of db.receipts.filter(
          (r) => r.unitId === u.id && !r.reversed && hasAt(session, u.id, "stock.adjust"),
        )) {
          if (
            (r.withoutOrder || [...r.items, ...r.consumables].some((i) => i.isBonus)) &&
            Date.parse(r.received.at) >= Date.parse(now()) - 7 * 86400000
          )
            add(
              "receipt_without_order",
              "receipt",
              r.id,
              u.id,
              "info",
              null,
              `NF ${r.invoice.number} ${r.withoutOrder ? "recebida sem pedido" : "recebida com bonificação ou doação"}`,
            );
          if (
            Date.parse(r.received.at) >= Date.parse(now()) - 30 * 86400000 &&
            r.items.some((i) => (i.priceVariancePercent ?? 0) > 5)
          )
            add("receipt_price_above_order", "receipt", r.id, u.id);
        }
        for (const r of db.requests.filter(
          (r) =>
            r.unitId === u.id &&
            r.status === "pending" &&
            hasAt(session, u.id, "stock.adjust") &&
            r.requested.userId !== session.user.id,
        ))
          add("stock_request_pending", "stock_request", r.id, u.id, "warning");
        const equipment = await createColdChainMock(session).equipments({ unitId: u.id });
        for (const e of equipment.items.filter((e) => e.status === "active")) {
          if (e.readingLate) add("temperature_reading_late", "cold_equipment", e.id, u.id);
          const last = db.readings
            .filter((r) => r.equipmentId === e.id)
            .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt) || b.id.localeCompare(a.id))[0];
          const outside = last?.outOfRange && !last.correctedById;
          const pending = db.readings.some((r) => r.equipmentId === e.id && r.awaitingConfirmation);
          if (outside || pending)
            add(
              "temperature_out_of_range",
              "cold_equipment",
              e.id,
              u.id,
              "critical",
              null,
              outside
                ? `${e.name}: última leitura fora da faixa`
                : `${e.name}: correção de leitura fora da faixa aguardando a confirmação de outra pessoa`,
            );
          // ADR-0045 etapa 4: a calibração ou a manutenção com a próxima data já passada (pela última ocorrência).
          for (const [due, what, on] of [
            [e.calibrationDue, "calibração", e.nextCalibrationOn],
            [e.maintenanceDue, "manutenção", e.nextMaintenanceOn],
          ] as const)
            if (due && on)
              add(
                "equipment_service_due",
                "cold_equipment",
                e.id,
                u.id,
                "warning",
                on,
                `${e.name}: ${what} prevista para ${on.split("-").reverse().join("/")} sem registro`,
              );
        }
        // ADR-0045 etapa 4: quarentena e bloqueios de temperatura esperando a avaliação técnica.
        for (const b of db.blocks
          .filter((b) => b.unitId === u.id && !b.ended && b.dosesRemaining > 0 && C.isEvaluatedBlockOrigin(b.origin))
          .sort((a, b) => a.created.at.localeCompare(b.created.at) || a.id.localeCompare(b.id)))
          add(
            "quarantine_awaiting_evaluation",
            "stock_block",
            b.id,
            u.id,
            "critical",
            null,
            `Lote ${b.lot.lotNumber}: ${b.dosesRemaining} doses em quarentena aguardando a avaliação técnica`,
          );
        // ADR-0038: a conferência do estoque físico (como a API, sem as rotinas da central).
        if (hasAt(session, u.id, "stock.adjust"))
          for (const r of db.inventories.filter(
            (r) => r.unitId === u.id && r.status === "submitted" && !counterIds(r).includes(session.user.id),
          )) {
            const lots = r.counts.filter((c) => c.difference !== 0).length;
            const what = r.scope === "daily" ? "Conferência do dia" : "Inventário";
            add(
              "inventory_awaiting_approval",
              "stock_inventory",
              r.id,
              u.id,
              lots ? "critical" : "warning",
              r.day,
              lots
                ? `${what} com diferença em ${lots} ${lots === 1 ? "lote" : "lotes"}, aguardando sua aprovação`
                : `${what} aguardando sua aprovação`,
            );
          }
        if (hasAt(session, u.id, "stock.count")) {
          const day = today(session, u.id);
          const consumed = db.movements
            .filter(
              (m) => m.unitId === u.id && m.kind === "consume" && dateInUnit(session, m.recorded.at, u.id) === day,
            )
            .map((m) => m.recorded.at)
            .sort()
            .at(-1);
          const checked = db.inventories
            .filter((r) => r.unitId === u.id && r.submitted && ["submitted", "approved", "closed"].includes(r.status))
            .map((r) => r.submitted!.at)
            .sort()
            .at(-1);
          if (consumed && (!checked || checked < consumed))
            add("daily_check_pending", "unit", u.id, u.id, "info", day, "Conferência do estoque de hoje pendente");
        }
        if (hasAt(session, u.id, "stock.count") || hasAt(session, u.id, "stock.adjust")) {
          const lastFull = db.inventories
            .filter((r) => r.unitId === u.id && r.scope === "full" && r.status === "approved" && r.approved)
            .map((r) => r.approved!.at)
            .sort()
            .at(-1);
          const base =
            lastFull ??
            db.movements
              .filter((m) => m.unitId === u.id)
              .map((m) => m.recorded.at)
              .sort()[0];
          if (base) {
            const baseDay = dateInUnit(session, base, u.id);
            const due = new Date(Date.parse(baseDay) + 30 * 86400000).toISOString().slice(0, 10);
            if (today(session, u.id) >= due)
              add(
                "inventory_overdue",
                "unit",
                u.id,
                u.id,
                "warning",
                due,
                lastFull
                  ? `Inventário completo atrasado: o último foi aprovado em ${baseDay.split("-").reverse().join("/")}`
                  : `Nenhum inventário completo aprovado desde ${baseDay.split("-").reverse().join("/")}`,
              );
          }
        }
        if (hasAt(session, u.id, "stock.loss"))
          for (const v of db.openVials.filter((v) => v.unitId === u.id && vialExpired(v))) {
            const left = openVialView(v).remainingDoses;
            if (left > 0)
              add(
                "open_vial_expired",
                "stock_open_vial",
                v.id,
                u.id,
                "critical",
                dateInUnit(session, v.expiresAt, u.id),
                `${v.lot.product.tradeName}, lote ${v.lot.lotNumber}: o frasco aberto venceu (registre a perda de ${left} ${left === 1 ? "dose" : "doses"})`,
              );
          }
        if (hasAt(session, u.id, "purchases.approve"))
          for (const o of supplies.orders.filter(
            (o) =>
              o.unitId === u.id &&
              o.status === "submitted" &&
              ![o.created.userId, o.submitted?.userId, ...o.editorIds].includes(session.user.id),
          ))
            add("purchase_awaiting_approval", "purchase_order", o.id, u.id, "info");
      }
      // (0.55.0) A regra da rede: desliga e muda a prioridade (como a API).
      return C.StockAlertListSchema.parse({ items: applyAlertRules(db, items) });
    },
  };
}
