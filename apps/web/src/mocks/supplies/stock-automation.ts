// API fictícia da AUTOMAÇÃO DO ESTOQUE (ADR-0045, etapa 2; 0.51.0), em memória, com as mesmas regras da API real
// (`apps/api/src/modules/stock/stock-automation.service.ts`):
// - leitura do código pelo mesmo `parseGs1` do contrato; o lote pelo número normalizado; avisos só do lote lido;
// - casamento da nota: código memorizado do fornecedor, GTIN e registro ANVISA votam; dois votos diferentes não
//   escolhem (`conflict`); o nome só sugere;
// - códigos do fornecedor aprendidos no recebimento fictício (`stock-receipts.ts`), desfeitos por quem gere o catálogo;
// - central de reservas das reservas sintéticas da semente (cada uma com o seu `reserve` no razão) e o reservado sem dono;
// - saídas do razão fictício por tipo, com o custo médio dos recebimentos não estornados (o saldo inicial fica sem
//   custo, como na central fictícia).
// Diferenças assumidas: sem transferências nem aplicações ligadas ao razão fictício (a origem dessas saídas fica nula).
import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { matchConsumable } from "./stock-consumables";
import { balances, dateInUnit, hasAt, type StockState } from "./stock-state";
import { authorize, fail, now, paginate, parse, today, type SuppliesStore } from "./store";

type AutomationData = Pick<
  StockData,
  "scan" | "matchReceiptItems" | "supplierCodes" | "removeSupplierCode" | "reservations" | "outflows"
>;

const DAY = 86_400_000;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const valueCents = (doses: number, ticks: bigint) => (BigInt(doses) * ticks + 50n) / 100n;
const fefo = (a: C.StockLotRef, b: C.StockLotRef) => a.expiresOn.localeCompare(b.expiresOn) || a.id.localeCompare(b.id);

const SCAN_MESSAGES: Record<C.StockScanWarningCode, string> = {
  gtin_unknown: "O GTIN lido não está em nenhuma apresentação do cadastro. Confira o produto ou cadastre o GTIN.",
  lot_not_found: "Nenhum lote com esse número.",
  lot_not_in_unit: "O lote existe, mas não tem dose nesta unidade.",
  lot_expired: "O lote está vencido: não pode ser aplicado, reservado nem transferido.",
  lot_blocked: "O lote tem doses bloqueadas nesta unidade; veja o motivo no bloqueio.",
  expiry_mismatch: "A validade do código é diferente da cadastrada no lote; confira antes de usar.",
};

/** Texto comparável: sem acento, minúsculo, palavras de 2 letras ou mais. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
}

const matchProduct = (p: C.VaccineProduct) => ({
  id: p.id,
  tradeName: p.tradeName,
  manufacturer: p.manufacturer,
  vaccineName: p.vaccineName,
});

export function createStockAutomationMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
): AutomationData {
  function inputUnit(id: string, permission: C.PermissionCode = "stock.read") {
    if (!hasAt(session, id, "stock.read") || !hasAt(session, id, permission)) fail("validation_failed", "unitId");
    return session.units.find((u) => u.id === id)!;
  }
  function readableUnits(unitId: string | undefined) {
    if (unitId) return [inputUnit(unitId)];
    const units = session.units
      .filter((u) => hasAt(session, u.id, "stock.read"))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    if (!units.length) fail("access.forbidden");
    return units;
  }
  /** Custo por dose (décimos de milésimo) de cada lote: média ponderada dos recebimentos não estornados. */
  function lotCosts() {
    const sums = new Map<string, { ticks: bigint; doses: bigint }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items)
        for (const line of item.lots) {
          const s = sums.get(line.lot.id) ?? { ticks: 0n, doses: 0n };
          s.ticks += BigInt(line.doses) * C.unitPriceToTicks(item.unitCostPerDose);
          s.doses += BigInt(line.doses);
          sums.set(line.lot.id, s);
        }
    const out = new Map<string, bigint>();
    for (const [id, s] of sums) if (s.doses > 0n) out.set(id, (s.ticks + s.doses / 2n) / s.doses);
    return out;
  }

  return {
    async scan(input) {
      await authorize(session, "stock.read");
      const data = parse(C.StockScanRequestSchema, input);
      const u = inputUnit(data.unitId);
      const reading = C.parseGs1(data.code, new Date(now()));
      const typed = reading.format === "unknown" ? data.code.trim() : "";
      const read = reading.lot ?? typed;
      const lotNumber = read ? C.normalizeLotNumber(read) : null;
      const warnings: C.StockScanResult["warnings"] = [];
      const warn = (code: C.StockScanWarningCode) => {
        if (!warnings.some((w) => w.code === code)) warnings.push({ code, message: SCAN_MESSAGES[code] });
      };
      const products = reading.gtin ? supplies.products.filter((p) => C.gtin14(p.gtin) === reading.gtin) : [];
      if (reading.gtin && !products.length) warn("gtin_unknown");
      const ids = new Set(products.map((p) => p.id));
      const here = new Map(balances(db, session, u.id).map((b) => [b.lot.id, b]));
      let lots: C.StockLotRef[] = [];
      if (lotNumber) {
        lots = db.lots
          .filter((l) => l.lotNumber.toUpperCase() === lotNumber && (!ids.size || ids.has(l.product.id)))
          .sort(fefo)
          .slice(0, 20);
        if (!lots.length) warn("lot_not_found");
      } else if (ids.size) {
        lots = db.lots
          .filter((l) => ids.has(l.product.id) && (here.get(l.id)?.onHand ?? 0) > 0)
          .sort(fefo)
          .slice(0, 50);
      }
      const todayHere = today(session, u.id);
      const out = lots.map((l) => {
        const b = here.get(l.id);
        const onHand = b?.onHand ?? 0,
          reserved = b?.reserved ?? 0,
          blocked = b?.blocked ?? 0;
        const daysToExpiry = daysBetween(todayHere, l.expiresOn);
        const expired = daysToExpiry < 0;
        const expiryMismatch = reading.expiresOn !== null && reading.expiresOn !== l.expiresOn;
        if (lotNumber) {
          if (!onHand) warn("lot_not_in_unit");
          if (expired) warn("lot_expired");
          if (blocked > 0) warn("lot_blocked");
          if (expiryMismatch) warn("expiry_mismatch");
        }
        return {
          lot: l,
          onHand,
          available: C.splitDoses({ onHand, reserved, blocked, expired }).available,
          reserved,
          blocked,
          expired,
          daysToExpiry,
          blockOrigins: [
            ...new Set(
              db.blocks
                .filter((v) => v.unitId === u.id && v.lot.id === l.id && !v.ended && v.dosesRemaining > 0)
                .map((v) => v.origin),
            ),
          ],
          expiryMismatch,
        };
      });
      return C.StockScanResultSchema.parse({
        reading,
        products: products.map((p) => ({
          id: p.id,
          tradeName: p.tradeName,
          manufacturer: p.manufacturer,
          vaccineId: p.vaccineId,
          vaccineName: p.vaccineName,
          gtin: p.gtin,
          active: p.status === "active",
        })),
        lots: out,
        warnings,
      });
    },

    async matchReceiptItems(input) {
      await authorize(session, "stock.receive");
      const data = parse(C.StockReceiptMatchRequestSchema, input);
      inputUnit(data.unitId, "stock.receive");
      // Sem fornecedor cadastrado (0.81.0), a busca segue pelo GTIN, pelo registro na Anvisa e pelo nome.
      const supplier =
        data.supplierId === null
          ? null
          : (supplies.suppliers.find((v) => v.id === data.supplierId) ?? fail("validation_failed", "supplierId"));
      const products = supplies.products.filter((p) => p.status === "active");
      const byId = new Map(products.map((p) => [p.id, p]));
      const named = products.map((p) => ({ product: p, words: new Set(words(`${p.tradeName} ${p.vaccineName}`)) }));
      const items = data.items.map((item) => {
        const link = item.supplierCode
          ? db.supplierCodes.find((c) => c.supplierId === supplier?.id && c.code === item.supplierCode)
          : undefined;
        const byCode = link && byId.has(link.productId) ? link.productId : null;
        const gtin = C.gtin14(item.gtin);
        const byGtin = gtin ? products.filter((p) => C.gtin14(p.gtin) === gtin) : [];
        const anvisa = (item.anvisaCode ?? "").replace(/\D/g, "");
        const byAnvisa = anvisa ? products.filter((p) => p.anvisaRegistration === anvisa) : [];
        const votes: [C.StockMatchMethod, string][] = [];
        if (byCode) votes.push(["supplier_code", byCode]);
        if (byGtin.length === 1) votes.push(["gtin", byGtin[0]!.id]);
        if (byAnvisa.length === 1) votes.push(["anvisa", byAnvisa[0]!.id]);
        const distinct = [...new Set(votes.map(([, id]) => id))];
        const consumable = matchConsumable(
          db,
          supplies,
          supplier?.id ?? null,
          item,
          byCode ? link!.lastUsedAt : null,
          distinct.length > 0,
        );
        if (consumable)
          return {
            productId: null,
            matchedBy: consumable.unitsPerPackage === null ? "gtin" : "supplier_code",
            commercialUnit: null,
            conflict: false,
            suggestions: [],
            consumable,
          };
        if (distinct.length === 1) {
          const method = votes[0]![0];
          return {
            productId: distinct[0]!,
            matchedBy: method,
            commercialUnit: method === "supplier_code" ? link!.commercialUnit : null,
            conflict: false,
            suggestions: [],
          };
        }
        if (distinct.length > 1)
          return {
            productId: null,
            matchedBy: null,
            commercialUnit: null,
            conflict: true,
            suggestions: distinct.map((id) => matchProduct(byId.get(id)!)),
          };
        const ambiguous = [...byGtin, ...byAnvisa];
        if (ambiguous.length)
          return {
            productId: null,
            matchedBy: null,
            commercialUnit: null,
            conflict: false,
            suggestions: [...new Map(ambiguous.map((p) => [p.id, matchProduct(p)])).values()],
          };
        const description = new Set(words(item.description));
        const scored = named
          .map(({ product, words: w }) => ({
            product,
            score: w.size ? [...w].filter((x) => description.has(x)).length / w.size : 0,
          }))
          .filter((s) => s.score >= 0.5)
          .sort((a, b) => b.score - a.score || a.product.tradeName.localeCompare(b.product.tradeName, "pt-BR"))
          .slice(0, 5);
        return {
          productId: null,
          matchedBy: null,
          commercialUnit: null,
          conflict: false,
          suggestions: scored.map((s) => matchProduct(s.product)),
        };
      });
      const existing =
        data.invoiceKey && hasAt(session, data.unitId, "stock.read")
          ? db.receipts.find(
              (r) =>
                !r.reversed &&
                r.unitId === data.unitId &&
                r.supplier.id === data.supplierId &&
                r.invoice.accessKey === data.invoiceKey,
            )
          : undefined;
      const aboveOrder = data.orderChecks?.map((i) => {
        if (!supplier) fail("validation_failed", "supplierId");
        const order = supplies.orders.find(
          (o) =>
            o.supplier.id === supplier!.id &&
            o.unitId === data.unitId &&
            C.RECEIVABLE_PURCHASE_ORDER_STATUSES.includes(o.status) &&
            o.items.some((line) => line.id === i.orderItemId),
        );
        const oi = order?.items.find((o) => o.id === i.orderItemId && o.productId === i.productId);
        if (supplier!.status !== "active" || !oi || oi.receivedDoses >= oi.doses) return null;
        const percent = C.priceVariancePercent(
          C.unitPriceToTicks(i.unitCostPerDose) * BigInt(oi.dosesPerPack),
          C.unitPriceToTicks(oi.packPrice),
        );
        return percent === null ? null : percent > 5;
      });
      return C.StockReceiptMatchSchema.parse({
        items,
        ...(existing ? { existingReceiptId: existing.id } : {}),
        ...(aboveOrder ? { aboveOrder } : {}),
      });
    },

    async supplierCodes(input) {
      await authorize(session, "stock.catalog.manage", true);
      const q = parse(C.StockSupplierCodeListQuerySchema, input);
      const supplierName = (id: string) => {
        const v = supplies.suppliers.find((s) => s.id === id);
        return v ? (v.tradeName ?? v.corporateName) : "Fornecedor";
      };
      const items = db.supplierCodes
        .filter(
          (c) => (!q.supplierId || c.supplierId === q.supplierId) && (!q.productId || c.productId === q.productId),
        )
        .map((c) => {
          const p = supplies.products.find((v) => v.id === c.productId) ?? fail("resource.not_found");
          return {
            id: c.id,
            supplier: { id: c.supplierId, name: supplierName(c.supplierId) },
            code: c.code,
            product: matchProduct(p),
            commercialUnit: c.commercialUnit,
            confirmed: c.confirmed,
            lastReceiptId: c.lastReceiptId,
            lastUsedAt: c.lastUsedAt,
          };
        })
        .sort((a, b) => a.supplier.name.localeCompare(b.supplier.name, "pt-BR") || a.code.localeCompare(b.code))
        .slice(0, C.STOCK_SUPPLIER_CODE_LIST_LIMIT);
      return C.StockSupplierCodeListSchema.parse({ items });
    },

    async removeSupplierCode(id) {
      await authorize(session, "stock.catalog.manage", true);
      const index = db.supplierCodes.findIndex((c) => c.id === id);
      if (index === -1) fail("resource.not_found");
      db.supplierCodes.splice(index, 1);
    },

    async reservations(input) {
      await authorize(session, "stock.read");
      const q = parse(C.StockReservationsQuerySchema, input);
      const units = readableUnits(q.unitId);
      const unitIds = new Set(units.map((u) => u.id));
      const at = Date.parse(now());
      const active = new Set<string>(C.APPOINTMENT_ACTIVE_STATUSES);
      const all = db.reservations.filter((r) => unitIds.has(r.unitId));
      const lotOf = new Map(db.lots.map((l) => [l.id, l]));
      const balanceOf = new Map(
        units.flatMap((u) => balances(db, session, u.id).map((b): [string, typeof b] => [`${u.id}:${b.lot.id}`, b])),
      );
      const rows = all
        .filter((r) => !q.vaccineId || r.vaccineId === q.vaccineId)
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id))
        .map((r) => {
          const lot = lotOf.get(r.lotId)!;
          const day = dateInUnit(session, r.startsAt, r.unitId);
          const alerts: C.StockReservationAlert[] = [];
          if (!active.has(r.appointmentStatus)) alerts.push("appointment_inactive");
          else if (day < today(session, r.unitId)) alerts.push("past_appointment");
          if (lot.expiresOn < day) alerts.push("expires_before_appointment");
          if ((balanceOf.get(`${r.unitId}:${r.lotId}`)?.blocked ?? 0) > 0) alerts.push("lot_blocked");
          return { r, lot, alerts };
        });
      const byAlert = Object.fromEntries(C.STOCK_RESERVATION_ALERTS.map((a) => [a, 0])) as Record<
        C.StockReservationAlert,
        number
      >;
      for (const row of rows) for (const a of row.alerts) byAlert[a] += 1;
      const vaccines = new Map<string, { name: string; reserved: number; next7Days: number; available: number }>();
      for (const { r, lot } of rows) {
        const v = vaccines.get(r.vaccineId) ?? {
          name: lot.product.vaccineName,
          reserved: 0,
          next7Days: 0,
          available: 0,
        };
        v.reserved += 1;
        const starts = Date.parse(r.startsAt);
        if (starts >= at && starts < at + 7 * DAY) v.next7Days += 1;
        vaccines.set(r.vaccineId, v);
      }
      for (const [key, b] of balanceOf) {
        const v = vaccines.get(b.lot.product.vaccineId);
        if (!v || b.onHand <= 0) continue;
        const unitId = key.split(":")[0]!;
        const expired = b.lot.expiresOn < today(session, unitId);
        v.available += C.splitDoses({ onHand: b.onHand, reserved: b.reserved, blocked: b.blocked, expired }).available;
      }
      const counts = new Map<string, number>();
      for (const r of all) counts.set(`${r.unitId}:${r.lotId}`, (counts.get(`${r.unitId}:${r.lotId}`) ?? 0) + 1);
      const mismatches = [...new Set([...balanceOf.keys(), ...counts.keys()])]
        .map((key) => {
          const [unitId, lotId] = key.split(":") as [string, string];
          return {
            unitId,
            unitName: units.find((u) => u.id === unitId)?.name ?? "",
            lot: lotOf.get(lotId)!,
            balanceReserved: balanceOf.get(key)?.reserved ?? 0,
            activeReservations: counts.get(key) ?? 0,
          };
        })
        .filter(
          (m) =>
            m.lot &&
            m.balanceReserved !== m.activeReservations &&
            (!q.vaccineId || m.lot.product.vaccineId === q.vaccineId),
        );
      const filtered = q.alert ? rows.filter((x) => x.alerts.includes(q.alert!)) : rows;
      const page = filtered.slice(0, C.STOCK_RESERVATION_ROWS_LIMIT);
      return C.StockReservationListSchema.parse({
        generatedAt: now(),
        units: units.map((u) => ({ id: u.id, name: u.name })),
        summary: {
          reservations: rows.length,
          withAlerts: rows.filter((x) => x.alerts.length).length,
          byAlert,
        },
        byVaccine: [...vaccines.entries()]
          .map(([vaccineId, v]) => ({
            vaccineId,
            vaccineName: v.name,
            reserved: v.reserved,
            available: v.available,
            next7Days: v.next7Days,
          }))
          .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, "pt-BR")),
        mismatches,
        rows: page.map(({ r, lot, alerts }) => ({
          reservationId: r.id,
          unitId: r.unitId,
          unitName: units.find((u) => u.id === r.unitId)!.name,
          appointmentId: r.appointmentId,
          startsAt: r.startsAt,
          appointmentStatus: r.appointmentStatus,
          patientName: hasAt(session, r.unitId, "patients.read") ? r.patientName : null,
          fromPackage: r.fromPackage,
          lot,
          reservedAt: r.createdAt,
          ageDays: Math.max(0, Math.floor((at - Date.parse(r.createdAt)) / DAY)),
          alerts,
        })),
        truncated: filtered.length > page.length,
      });
    },

    async outflows(input) {
      await authorize(session, "stock.read");
      const q = parse(C.StockOutflowsQuerySchema, input);
      const units = readableUnits(q.unitId);
      const unitIds = new Set(units.map((u) => u.id));
      const financial = units.every((u) => hasAt(session, u.id, "stock.costs.read"));
      const to = q.to ?? today(session, units[0]!.id);
      const from = q.from ?? addDays(to, -30);
      if (from > to) fail("validation_failed", "from");
      if (daysBetween(from, to) + 1 > C.STOCK_OUTFLOW_MAX_DAYS) fail("validation_failed", "from");
      const classOf = new Map(C.STOCK_OUTFLOW_CLASSES.map((c) => [C.STOCK_OUTFLOW_KINDS[c] as string, c]));
      const inScope = (m: C.StockMovement) => {
        const day = dateInUnit(session, m.recorded.at, m.unitId);
        return (
          unitIds.has(m.unitId) && day >= from && day <= to && (!q.vaccineId || m.lot.product.vaccineId === q.vaccineId)
        );
      };
      const outs = db.movements.filter((m) => m.onHandDelta < 0 && classOf.has(m.kind) && inScope(m));
      const costs = financial ? lotCosts() : new Map<string, bigint>();
      const listed = outs
        .filter((m) => !q.class || classOf.get(m.kind) === q.class)
        .sort((a, b) => b.id.localeCompare(a.id));
      const page = paginate(listed, q);
      const items = page.items.map((m): C.StockOutflow => {
        const cls = classOf.get(m.kind)!;
        const doses = -m.onHandDelta;
        const ticks = costs.get(m.lot.id);
        const loss = cls === "loss" ? C.StockLossReasonSchema.safeParse(m.reason) : null;
        const source: C.StockOutflow["source"] =
          m.kind === "adjust_out" && m.inventoryId
            ? { type: "inventory", id: m.inventoryId }
            : m.kind === "reversal" && m.receiptId
              ? { type: "receipt", id: m.receiptId }
              : m.requestId
                ? { type: "request", id: m.requestId }
                : null;
        return {
          movementId: m.id,
          unitId: m.unitId,
          unitName: m.unitName,
          recordedAt: m.recorded.at,
          class: cls,
          lossReason: loss?.success ? loss.data : null,
          lot: m.lot,
          doses,
          recordedBy: m.recorded.userId ? { id: m.recorded.userId, name: m.recorded.name } : null,
          source,
          unitCost: financial && ticks !== undefined ? C.ticksToUnitPrice(ticks) : null,
          cost: financial && ticks !== undefined ? C.centsToMoney(valueCents(doses, ticks)) : null,
          dosesWithoutCost: financial && ticks === undefined ? doses : 0,
        };
      });
      const totals = new Map<C.StockOutflowClass, { movements: number; doses: number; ticks: bigint; none: number }>();
      for (const m of outs) {
        const cls = classOf.get(m.kind)!;
        const t = totals.get(cls) ?? { movements: 0, doses: 0, ticks: 0n, none: 0 };
        const doses = -m.onHandDelta;
        t.movements += 1;
        t.doses += doses;
        if (financial) {
          const ticks = costs.get(m.lot.id);
          if (ticks === undefined) t.none += doses;
          else t.ticks += BigInt(doses) * ticks;
        }
        totals.set(cls, t);
      }
      const reversals = db.movements.filter(
        (m) => m.kind === "application_reversal" && m.onHandDelta > 0 && inScope(m),
      );
      return C.StockOutflowPageSchema.parse({
        items,
        nextCursor: page.nextCursor,
        from,
        to,
        financial,
        totals: C.STOCK_OUTFLOW_CLASSES.filter((c) => totals.has(c)).map((c) => {
          const t = totals.get(c)!;
          return {
            class: c,
            movements: t.movements,
            doses: t.doses,
            cost: financial ? C.centsToMoney((t.ticks + 50n) / 100n) : null,
            dosesWithoutCost: t.none,
          };
        }),
        applicationReversals: {
          movements: reversals.length,
          doses: reversals.reduce((n, m) => n + m.onHandDelta, 0),
        },
      });
    },
  };
}
