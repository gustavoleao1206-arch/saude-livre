import * as C from "@sl/contracts";
import type { z } from "zod";
import type { StockData } from "@/features/stock/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { authorize, fail, now, paginate, parse, today, type SuppliesStore } from "./store";
import {
  atomic,
  attachmentsOf,
  balance,
  committedOn,
  dateInUnit,
  hasAt,
  lotLocations,
  post,
  recallFor,
  stamp,
  stockId,
  unit,
  type MockDisposal,
  type MockEvaluation,
  type StockState,
} from "./stock-state";

/*
 * Gestão sanitária do estoque (ADR-0045 etapa 4; contratos 0.54.0), com as regras da API (`StockSanitaryService`,
 * `StockTraceService`): avaliação técnica dos bloqueios de qualidade, impacto na agenda, descarte formal das perdas
 * físicas, central de perdas, rastreabilidade do lote, relatório do recolhimento e arquivos.
 *
 * Diferenças da API, só da massa fictícia:
 * - aplicações = as baixas `consume` do razão (menos os estornos `application_reversal`); as pessoas vacinadas não
 *   existem aqui (`people` sempre vazio), mas `peopleRestricted` segue a regra das permissões;
 * - custo do lote = média dos recebimentos não estornados (como a central fictícia; sem o saldo inicial);
 * - não há transferências nesta massa (`transfers` vazio) nem auditoria.
 */

type SanitaryOps =
  | "blockDetail"
  | "evaluateBlock"
  | "setLotLocation"
  | "lossSummary"
  | "pendingDisposals"
  | "disposals"
  | "createDisposal"
  | "cancelDisposal"
  | "lotTrace"
  | "recallReport"
  | "attachments"
  | "uploadAttachment"
  | "downloadAttachment";

/** O que a fachada fictícia do estoque empresta: a leitura do bloqueio e a perda dentro da transação. */
export interface StockSanitaryDeps {
  blockView(b: C.StockBlock): C.StockBlock;
  loss(data: z.output<typeof C.StockLossCreateRequestSchema>, options: { evaluation: boolean }): C.StockLossResult;
}

const DAY = 86_400_000;
/** Agendamentos afetados no detalhe e perdas listadas para o descarte (como a API). */
const MAX_BLOCK_APPOINTMENTS = 500;
const MAX_PENDING_DISPOSALS = 500;
const WITHOUT_DISPOSAL: readonly string[] = C.STOCK_LOSS_REASONS_WITHOUT_DISPOSAL;
/** Quem cria cada registro com arquivo também envia o arquivo (seção 36). */
const ATTACHMENT_PERMISSION: Record<C.StockAttachmentOwner, C.PermissionCode> = {
  disposal: "stock.loss",
  block_evaluation: "stock.quality.release",
  equipment_event: "stock.temperature.record",
};
const ACTIVE_APPOINTMENT: readonly string[] = ["scheduled", "confirmed", "arrived", "in_service"];

/** O motivo gravado no razão, ou "Outro" se não for do catálogo (como a API). */
const lossReasonOf = (reason: string | null): C.StockLossReason =>
  (C.STOCK_LOSS_REASONS as readonly string[]).includes(reason ?? "") ? (reason as C.StockLossReason) : "other";
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** O tipo pelo conteúdo (os primeiros bytes), nunca pelo nome: a `sniffAttachmentType` da API. */
function sniffAttachmentType(data: Uint8Array): C.StockAttachmentType | null {
  const text = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to));
  if (data.length >= 5 && text(0, 5) === "%PDF-") return "application/pdf";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= 8 && png.every((b, i) => data[i] === b)) return "image/png";
  if (data.length >= 12 && text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  return null;
}
/** O nome sem o caminho, até 120 caracteres (guardando a extensão), como a fachada envia. */
function baseName(name: string) {
  const base = (name.split(/[\\/]/).pop() ?? "").trim() || "arquivo";
  if (base.length <= 120) return base;
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : "";
  return base.slice(0, 120 - extension.length) + extension;
}

export function createStockSanitaryMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
  deps: StockSanitaryDeps,
): Pick<StockData, SanitaryOps> {
  const read = () => authorize(session, "stock.read");
  const tx = <T>(fn: () => T) => atomic(supplies, db, fn);
  const unitName = (id: string) => session.units.find((u) => u.id === id)?.name ?? "Outra unidade";
  const readable = () => session.units.filter((u) => hasAt(session, u.id, "stock.read")).map((u) => u.id);
  const currentLot = (ref: C.StockLotRef) => db.lots.find((l) => l.id === ref.id) ?? ref;
  function inputUnit(id: string, permission: C.PermissionCode = "stock.read") {
    if (!hasAt(session, id, "stock.read") || !hasAt(session, id, permission)) fail("validation_failed", "unitId");
    return unit(session, id, permission);
  }
  /** Aplicações (baixas da aplicação menos os estornos) do lote na unidade, opcionalmente antes de um instante. */
  function applied(unitId: string, lotIds: readonly string[], before?: string) {
    const n = db.movements
      .filter(
        (m) =>
          m.unitId === unitId &&
          lotIds.includes(m.lot.id) &&
          (m.kind === "consume" || m.kind === "application_reversal") &&
          (!before || m.recorded.at < before),
      )
      .reduce((s, m) => s - m.onHandDelta, 0);
    return Math.max(0, n);
  }

  // ---------------------------------------------------------------- bloqueio: detalhe e avaliação técnica

  // O esquema do contrato descarta a unidade e o lançamento (só da loja fictícia).
  const evaluationView = (e: MockEvaluation) =>
    C.StockBlockEvaluationSchema.parse({ ...e, attachments: attachmentsOf(db, "block_evaluation", e.id) });
  function findBlock(id: string) {
    const b = db.blocks.find((v) => v.id === id);
    if (!b || !hasAt(session, b.unitId, "stock.read")) fail("resource.not_found");
    return b;
  }
  function appointmentsOf(b: C.StockBlock): C.StockBlockAppointment[] {
    const names = hasAt(session, b.unitId, "patients.read");
    return db.blockItems
      .filter((i) => i.blockId === b.id)
      .sort((x, y) => x.startsAt.localeCompare(y.startsAt) || x.itemId.localeCompare(y.itemId))
      .slice(0, MAX_BLOCK_APPOINTMENTS)
      .map((i) => {
        const now = db.reservations.find((r) => r.id === i.itemId);
        return {
          appointmentId: i.appointmentId,
          itemId: i.itemId,
          startsAt: i.startsAt,
          appointmentStatus: i.appointmentStatus,
          vaccineName: i.vaccineName,
          patientName: names ? i.patientName : null,
          nowReserved: now
            ? { lotId: now.lotId, lotNumber: db.lots.find((l) => l.id === now.lotId)?.lotNumber ?? "" }
            : null,
        };
      });
  }

  // ---------------------------------------------------------------- descartes

  const disposed = (movementId: string) => db.disposals.some((d) => !d.cancelled && d.movementIds.includes(movementId));
  /** Perdas físicas (com o produto em mãos para destinar): não o extravio. */
  const physical = (m: C.StockMovement) =>
    m.kind === "loss" && m.onHandDelta < 0 && !WITHOUT_DISPOSAL.includes(m.reason ?? "");
  function lossView(m: C.StockMovement): C.StockPendingDisposal {
    const l = currentLot(m.lot);
    return {
      movementId: m.id,
      recordedAt: m.recorded.at,
      lot: l,
      vaccineName: l.product.vaccineName,
      doses: -m.onHandDelta,
      reason: lossReasonOf(m.reason),
      recorded: m.recorded,
    };
  }
  function disposalView(d: MockDisposal): C.StockDisposal {
    const items = d.movementIds
      .map((id) => db.movements.find((m) => m.id === id)!)
      .map(lossView)
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    return C.StockDisposalSchema.parse({
      id: d.id,
      unitId: d.unitId,
      unitName: unitName(d.unitId),
      destination: d.destination,
      companyName: d.companyName,
      companyDocument: d.companyDocument,
      manifestNumber: d.manifestNumber,
      disposedOn: d.disposedOn,
      note: d.note,
      doses: items.reduce((s, i) => s + i.doses, 0),
      items,
      created: d.created,
      cancelled: d.cancelled,
      attachments: attachmentsOf(db, "disposal", d.id),
    });
  }

  // ---------------------------------------------------------------- central de perdas

  /** Custo por dose de cada lote (décimos de milésimo): média ponderada dos recebimentos não estornados. */
  function lotCosts() {
    const sums = new Map<string, { ticks: bigint; doses: bigint }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items)
        for (const l of item.lots) {
          const s = sums.get(l.lot.id) ?? { ticks: 0n, doses: 0n };
          s.ticks += BigInt(l.doses) * C.unitPriceToTicks(item.unitCostPerDose);
          s.doses += BigInt(l.doses);
          sums.set(l.lot.id, s);
        }
    const out = new Map<string, bigint>();
    for (const [id, s] of sums) if (s.doses > 0n) out.set(id, (s.ticks + s.doses / 2n) / s.doses);
    return out;
  }
  /** O fornecedor do primeiro recebimento (não estornado) do lote; sem recebimento, "Não atribuível". */
  function supplierOf(lotId: string) {
    const r = db.receipts
      .filter((r) => !r.reversed && r.items.some((i) => i.lots.some((l) => l.lot.id === lotId)))
      .sort((a, b) => a.received.at.localeCompare(b.received.at) || a.id.localeCompare(b.id))[0];
    return r ? { key: r.supplier.id, label: r.supplier.name } : { key: "none", label: "Não atribuível" };
  }

  // ---------------------------------------------------------------- arquivos

  function ownerUnit(ownerType: C.StockAttachmentOwner, ownerId: string) {
    const row =
      ownerType === "disposal"
        ? db.disposals.find((d) => d.id === ownerId)
        : ownerType === "block_evaluation"
          ? db.evaluations.find((e) => e.id === ownerId)
          : db.equipmentEvents.find((e) => e.id === ownerId);
    if (!row || !hasAt(session, row.unitId, "stock.read")) fail("resource.not_found");
    return row.unitId;
  }
  const attachmentInvalid = () =>
    new ProblemError(
      problemFromCode("stock.attachment_invalid", {
        detail: "Envie um PDF ou uma imagem (JPG, PNG ou WebP) de até 5 MB.",
      }),
    );

  return {
    async blockDetail(id) {
      await read();
      const b = findBlock(id);
      const block = deps.blockView(b);
      return C.StockBlockDetailSchema.parse({
        block,
        evaluations: db.evaluations
          .filter((e) => e.blockId === id)
          .sort((x, y) => x.evaluated.at.localeCompare(y.evaluated.at) || x.id.localeCompare(y.id))
          .map(evaluationView),
        appointments: appointmentsOf(b),
        equipmentName: b.equipmentId ? (db.equipments.find((e) => e.id === b.equipmentId)?.name ?? null) : null,
        canEvaluate: block.awaitingEvaluation && hasAt(session, b.unitId, "stock.quality.release"),
      });
    },
    async evaluateBlock(id, input) {
      await read();
      const data = parse(C.StockBlockEvaluationRequestSchema, input);
      const b = findBlock(id);
      if (!hasAt(session, b.unitId, "stock.quality.release")) fail("access.forbidden");
      return tx(() => {
        if (!C.isEvaluatedBlockOrigin(b.origin)) fail("stock.block_origin_forbidden");
        // As doses de um pedido pendente (descarte acima do limite) ficam no bloqueio e não se avaliam de novo.
        if (b.ended || data.doses > b.dosesRemaining - committedOn(db, b.id))
          fail("stock.insufficient_available", "doses");
        const l = currentLot(b.lot);
        let movementId: string | null = null,
          loss: C.StockLossResult | null = null;
        if (data.decision === "release") {
          if (l.expiresOn < today(session, b.unitId)) fail("stock.lot_expired");
          if (recallFor(db, l)) fail("stock.lot_recalled");
          movementId = post(db, session, {
            unitId: b.unitId,
            lot: l,
            kind: "unblock",
            onHandDelta: 0,
            blockedDelta: -data.doses,
            blockId: b.id,
            reason: b.origin,
            note: data.evidence,
          }).id;
        } else {
          loss = deps.loss(
            parse(C.StockLossCreateRequestSchema, {
              unitId: b.unitId,
              lotId: l.id,
              doses: data.doses,
              reason: data.lossReason,
              note: data.evidence,
              blockId: b.id,
            }),
            { evaluation: true },
          );
          movementId = loss.movementId;
        }
        const e: MockEvaluation = {
          id: stockId(db),
          blockId: b.id,
          unitId: b.unitId,
          decision: data.decision,
          doses: data.doses,
          justification: data.justification,
          evidence: data.evidence,
          lossReason: data.decision === "discard" ? data.lossReason! : null,
          lossRequestId: loss?.request?.id ?? null,
          evaluated: stamp(session),
          movementId,
        };
        db.evaluations.push(e);
        return C.StockBlockEvaluationResultSchema.parse({
          evaluation: evaluationView(e),
          block: deps.blockView(b),
          loss,
        });
      });
    },
    async setLotLocation(input) {
      await read();
      await authorize(session, "stock.temperature.record");
      const data = parse(C.StockLotLocationRequestSchema, input);
      const u = inputUnit(data.unitId, "stock.temperature.record");
      const eq = db.equipments.find((e) => e.id === data.equipmentId);
      if (!eq || eq.unitId !== u.id || eq.status !== "active") fail("validation_failed", "equipmentId");
      if (
        !db.lots.some((l) => l.id === data.lotId) ||
        !db.movements.some((m) => m.unitId === u.id && m.lot.id === data.lotId)
      )
        fail("validation_failed", "lotId");
      let current = db.lotLocations.find((l) => l.unitId === u.id && l.lotId === data.lotId);
      // Repetir o mesmo equipamento não muda nada (nem quem marcou).
      if (!current) {
        current = { unitId: u.id, lotId: data.lotId, equipmentId: data.equipmentId, updated: stamp(session) };
        db.lotLocations.push(current);
      } else if (current.equipmentId !== data.equipmentId) {
        current.equipmentId = data.equipmentId;
        current.updated = stamp(session);
      }
      return C.StockLotLocationSchema.parse({ ...current, equipmentName: eq.name });
    },

    async lossSummary(input) {
      await read();
      const q = parse(C.StockLossSummaryQuerySchema, input);
      const units = q.unitId ? [inputUnit(q.unitId)] : session.units.filter((u) => hasAt(session, u.id, "stock.read"));
      const ids = units.map((u) => u.id);
      const financial = units.length > 0 && units.every((u) => hasAt(session, u.id, "stock.costs.read"));
      const costs = lotCosts();
      const facts = db.movements.flatMap((m) => {
        if (!ids.includes(m.unitId)) return [];
        const isLoss = m.kind === "loss" && m.onHandDelta < 0;
        if (!isLoss && !(m.kind === "adjust_out" && m.inventoryId)) return [];
        const day = dateInUnit(session, m.recorded.at, m.unitId);
        if (day < q.from || day > q.to) return [];
        const l = currentLot(m.lot),
          ticks = costs.get(l.id),
          doses = -m.onHandDelta,
          supplier = supplierOf(l.id);
        return [
          {
            unitId: m.unitId,
            unitName: unitName(m.unitId),
            month: day.slice(0, 7),
            vaccineId: l.product.vaccineId,
            vaccineName: l.product.vaccineName,
            supplierKey: supplier.key,
            supplierName: supplier.label,
            reason: isLoss ? lossReasonOf(m.reason) : C.STOCK_LOSS_SUMMARY_INVENTORY,
            doses,
            ticks: ticks === undefined ? 0n : BigInt(doses) * ticks,
            noCostDoses: ticks === undefined ? doses : 0,
          },
        ];
      });
      type Fact = (typeof facts)[number];
      const total = facts.reduce((s, f) => s + f.doses, 0);
      const cents = (ticks: bigint) => C.centsToMoney((ticks + 50n) / 100n);
      const group = (key: (f: Fact) => string, label: (f: Fact) => string, order: "key" | "doses") => {
        const map = new Map<string, { label: string; doses: number; ticks: bigint; noCost: number }>();
        for (const f of facts) {
          const row = map.get(key(f)) ?? { label: label(f), doses: 0, ticks: 0n, noCost: 0 };
          row.doses += f.doses;
          row.ticks += f.ticks;
          row.noCost += f.noCostDoses;
          map.set(key(f), row);
        }
        const rows = [...map.entries()].map(([k, r]) => ({
          key: k,
          label: r.label,
          doses: r.doses,
          cost: financial ? cents(r.ticks) : null,
          noCostDoses: r.noCost,
          share: pct(r.doses, total),
        }));
        return order === "key"
          ? rows.sort((a, b) => a.key.localeCompare(b.key))
          : rows.sort((a, b) => b.doses - a.doses || a.label.localeCompare(b.label, "pt-BR"));
      };
      const appliedN = db.movements
        .filter(
          (m) =>
            ids.includes(m.unitId) &&
            (m.kind === "consume" || m.kind === "application_reversal") &&
            dateInUnit(session, m.recorded.at, m.unitId) >= q.from &&
            dateInUnit(session, m.recorded.at, m.unitId) <= q.to,
        )
        .reduce((s, m) => s - m.onHandDelta, 0);
      const awaiting = db.movements
        .filter((m) => ids.includes(m.unitId) && physical(m) && !disposed(m.id))
        .reduce((s, m) => s - m.onHandDelta, 0);
      return C.StockLossSummarySchema.parse({
        from: q.from,
        to: q.to,
        unitIds: ids,
        financial,
        totals: {
          doses: total,
          applied: Math.max(0, appliedN),
          lossRate: total + appliedN > 0 ? pct(total, total + Math.max(0, appliedN)) : null,
          cost: financial ? cents(facts.reduce((s, f) => s + f.ticks, 0n)) : null,
          noCostDoses: facts.reduce((s, f) => s + f.noCostDoses, 0),
          awaitingDisposal: awaiting,
        },
        byMonth: group(
          (f) => f.month,
          (f) => `${f.month.slice(5, 7)}/${f.month.slice(0, 4)}`,
          "key",
        ),
        byYear: group(
          (f) => f.month.slice(0, 4),
          (f) => f.month.slice(0, 4),
          "key",
        ),
        byVaccine: group(
          (f) => f.vaccineId,
          (f) => f.vaccineName,
          "doses",
        ),
        byUnit: group(
          (f) => f.unitId,
          (f) => f.unitName,
          "doses",
        ),
        byReason: group(
          (f) => f.reason,
          (f) =>
            f.reason === C.STOCK_LOSS_SUMMARY_INVENTORY
              ? C.STOCK_LOSS_SUMMARY_INVENTORY_LABEL
              : C.STOCK_LOSS_REASON_LABELS[f.reason as C.StockLossReason],
          "doses",
        ),
        bySupplier: group(
          (f) => f.supplierKey,
          (f) => f.supplierName,
          "doses",
        ),
      });
    },
    async pendingDisposals(input) {
      await read();
      const q = parse(C.StockPendingDisposalQuerySchema, input);
      inputUnit(q.unitId);
      const since = new Date(Date.parse(now()) - q.days * DAY).toISOString();
      return C.StockPendingDisposalListSchema.parse({
        items: db.movements
          .filter((m) => m.unitId === q.unitId && physical(m) && m.recorded.at >= since && !disposed(m.id))
          .sort((a, b) => b.recorded.at.localeCompare(a.recorded.at) || b.id.localeCompare(a.id))
          .slice(0, MAX_PENDING_DISPOSALS)
          .map(lossView),
      });
    },
    async disposals(input) {
      await read();
      const q = parse(C.StockDisposalListQuerySchema, input);
      if (q.unitId) inputUnit(q.unitId);
      const units = readable();
      return C.StockDisposalPageSchema.parse(
        paginate(
          db.disposals
            .filter(
              (d) =>
                units.includes(d.unitId) &&
                (!q.unitId || d.unitId === q.unitId) &&
                (!q.from || d.disposedOn >= q.from) &&
                (!q.to || d.disposedOn <= q.to),
            )
            .sort((a, b) => b.id.localeCompare(a.id))
            .map(disposalView),
          q,
        ),
      );
    },
    async createDisposal(input) {
      await read();
      await authorize(session, "stock.loss");
      const data = parse(C.StockDisposalCreateRequestSchema, input);
      const u = inputUnit(data.unitId, "stock.loss");
      if (data.disposedOn > today(session, u.id)) fail("validation_failed", "disposedOn");
      return tx(() => {
        const movements = data.movementIds.map((id) =>
          db.movements.find((m) => m.id === id && m.unitId === u.id && physical(m) && !disposed(m.id)),
        );
        if (movements.some((m) => !m)) fail("stock.disposal_invalid", "movementIds");
        if (movements.some((m) => dateInUnit(session, m!.recorded.at, u.id) > data.disposedOn))
          fail("validation_failed", "disposedOn");
        const d: MockDisposal = {
          id: stockId(db),
          unitId: u.id,
          destination: data.destination,
          companyName: data.companyName,
          companyDocument: data.companyDocument,
          manifestNumber: data.manifestNumber,
          disposedOn: data.disposedOn,
          note: data.note,
          movementIds: [...data.movementIds],
          created: stamp(session),
          cancelled: null,
        };
        db.disposals.push(d);
        return disposalView(d);
      });
    },
    async cancelDisposal(id, input) {
      await read();
      const data = parse(C.StockDisposalCancelRequestSchema, input);
      const d = db.disposals.find((v) => v.id === id);
      if (!d || !hasAt(session, d.unitId, "stock.read")) fail("resource.not_found");
      if (!hasAt(session, d.unitId, "stock.adjust")) fail("access.forbidden");
      if (d.cancelled) fail("stock.disposal_cancelled");
      // O registro fica, e as perdas voltam a aguardar destinação.
      d.cancelled = { ...stamp(session), reason: data.reason };
      return disposalView(d);
    },

    async lotTrace(lotId) {
      await read();
      const units = readable();
      const l = db.lots.find((v) => v.id === lotId);
      if (!l || units.length === 0) fail("resource.not_found");
      const moves = db.movements.filter((m) => m.lot.id === lotId && units.includes(m.unitId));
      const unitIds = [...new Set(moves.map((m) => m.unitId))];
      // A rastreabilidade só vale para o lote que passou por alguma unidade que a pessoa lê.
      if (unitIds.length === 0) fail("resource.not_found");
      const activeDisposals = db.disposals.filter((d) => !d.cancelled && units.includes(d.unitId));
      const disposedRows = activeDisposals
        .map((d) => ({
          d,
          doses: d.movementIds
            .map((id) => db.movements.find((m) => m.id === id)!)
            .filter((m) => m.lot.id === lotId)
            .reduce((s, m) => s - m.onHandDelta, 0),
        }))
        .filter((r) => r.doses > 0)
        .sort((a, b) => a.d.disposedOn.localeCompare(b.d.disposedOn) || a.d.id.localeCompare(b.d.id));
      const applications = unitIds
        .map((unitId) => ({ unitId, unitName: unitName(unitId), doses: applied(unitId, [lotId]) }))
        .filter((a) => a.doses > 0)
        .sort((a, b) => a.unitName.localeCompare(b.unitName, "pt-BR"));
      const rows = unitIds
        .map((unitId) => {
          const b = balance(db, session, unitId, l);
          const sumOf = (...kinds: C.StockMovementKind[]) =>
            moves.filter((m) => m.unitId === unitId && kinds.includes(m.kind)).reduce((s, m) => s + m.onHandDelta, 0);
          const lostBy = new Map<C.StockLossReason, number>();
          for (const m of moves.filter((m) => m.unitId === unitId && m.kind === "loss")) {
            const reason = lossReasonOf(m.reason);
            lostBy.set(reason, (lostBy.get(reason) ?? 0) - m.onHandDelta);
          }
          const location = lotLocations(db, session, { unitIds: [unitId], lotId })[0];
          return {
            unitId,
            unitName: unitName(unitId),
            onHand: b.onHand,
            available: b.expired ? 0 : Math.max(0, b.onHand - b.reserved - b.blocked),
            reserved: b.reserved,
            blocked: b.blocked,
            expired: b.expired ? b.onHand : 0,
            received: sumOf("entry", "opening", "reversal"),
            transferredIn: sumOf("transfer_in"),
            transferredOut: -sumOf("transfer_out"),
            applied: applied(unitId, [lotId]),
            lost: -sumOf("loss"),
            lostByReason: [...lostBy.entries()]
              .filter(([, doses]) => doses > 0)
              .map(([reason, doses]) => ({ reason, doses }))
              .sort((a, b) => b.doses - a.doses),
            disposed: disposedRows.filter((r) => r.d.unitId === unitId).reduce((s, r) => s + r.doses, 0),
            adjusted: sumOf("adjust_in", "adjust_out", "return_to_supplier"),
            equipmentName: location ? (db.equipments.find((e) => e.id === location.equipmentId)?.name ?? null) : null,
          };
        })
        .sort((a, b) => a.unitName.localeCompare(b.unitName, "pt-BR"));
      const receipts = db.receipts
        .filter(
          (r) => !r.reversed && units.includes(r.unitId) && r.items.some((i) => i.lots.some((v) => v.lot.id === lotId)),
        )
        .sort((a, b) => a.received.at.localeCompare(b.received.at) || a.id.localeCompare(b.id))
        .map((r) => {
          const items = r.items.filter((i) => i.lots.some((v) => v.lot.id === lotId));
          return {
            receiptId: r.id,
            unitId: r.unitId,
            unitName: unitName(r.unitId),
            supplierName: r.supplier.name,
            invoiceNumber: String(r.invoice.number),
            invoiceKey: r.invoice.accessKey,
            receivedAt: r.received.at,
            doses: items
              .flatMap((i) => i.lots)
              .filter((v) => v.lot.id === lotId)
              .reduce((s, v) => s + v.doses, 0),
            bonus: items.some((i) => i.isBonus),
          };
        });
      const manufacturer = l.product.manufacturer.toLocaleLowerCase("pt-BR");
      return C.StockLotTraceSchema.parse({
        lot: l,
        vaccineName: l.product.vaccineName,
        presentationName: l.product.tradeName,
        manufacturer: l.product.manufacturer,
        receipts,
        units: rows,
        // Esta massa não tem transferências.
        transfers: [],
        blocks: db.blocks
          .filter((b) => b.lot.id === lotId && units.includes(b.unitId))
          .sort((a, b) => a.created.at.localeCompare(b.created.at) || a.id.localeCompare(b.id))
          .map((b) => ({
            id: b.id,
            unitName: unitName(b.unitId),
            origin: b.origin,
            quarantineReason: b.quarantineReason,
            reason: b.reason,
            dosesInitial: b.dosesInitial,
            dosesRemaining: b.dosesRemaining,
            createdAt: b.created.at,
            endedAt: b.ended?.at ?? null,
            evaluations: db.evaluations
              .filter((e) => e.blockId === b.id)
              .sort((x, y) => x.evaluated.at.localeCompare(y.evaluated.at) || x.id.localeCompare(y.id))
              .map((e) => ({ decision: e.decision, doses: e.doses, at: e.evaluated.at })),
          })),
        recalls: db.recalls
          .filter(
            (r) =>
              r.lotNumber === l.lotNumber &&
              ((r.vaccineId !== null && r.vaccineId === l.product.vaccineId) ||
                (r.manufacturer !== null && r.manufacturer.toLocaleLowerCase("pt-BR") === manufacturer)),
          )
          .sort((a, b) => a.created.at.localeCompare(b.created.at))
          .map((r) => ({ id: r.id, reason: r.reason, active: r.active, createdAt: r.created.at })),
        disposals: disposedRows.map(({ d, doses }) => ({
          disposalId: d.id,
          unitName: unitName(d.unitId),
          destination: d.destination,
          disposedOn: d.disposedOn,
          doses,
        })),
        applicationsByUnit: applications,
        people: [],
        peopleRestricted: applications.some((a) => !hasAt(session, a.unitId, "applications.read")),
        peopleTruncated: false,
      });
    },
    async recallReport(recallId) {
      await read();
      const units = readable();
      const r = db.recalls.find((v) => v.id === recallId);
      if (!r || units.length === 0) fail("resource.not_found");
      // Os lotes do recolhimento: o mesmo critério do registro (número, e a vacina ou o fabricante).
      const lotIds = db.lots
        .filter(
          (l) =>
            l.lotNumber === r.lotNumber &&
            ((r.vaccineId !== null && l.product.vaccineId === r.vaccineId) ||
              (r.manufacturer !== null &&
                l.product.manufacturer.toLocaleLowerCase("pt-BR") === r.manufacturer.toLocaleLowerCase("pt-BR"))),
        )
        .map((l) => l.id);
      const blocks = db.blocks.filter((b) => b.recallId === r.id && units.includes(b.unitId));
      const onHand = (unitId: string, lotId: string) =>
        db.movements.some((m) => m.unitId === unitId && m.lot.id === lotId)
          ? balance(
              db,
              session,
              unitId,
              db.lots.find((l) => l.id === lotId)!,
            ).onHand
          : 0;
      const unitIds = units.filter(
        (unitId) =>
          blocks.some((b) => b.unitId === unitId) ||
          lotIds.some((id) => onHand(unitId, id) > 0 || applied(unitId, [id], r.created.at) > 0),
      );
      const rows = unitIds
        .map((unitId) => {
          const items = db.blockItems.filter((i) => blocks.some((b) => b.id === i.blockId && b.unitId === unitId));
          const appointments = new Set(items.map((i) => i.appointmentId));
          const withoutDose = new Set(
            items
              .filter(
                (i) =>
                  ACTIVE_APPOINTMENT.includes(i.appointmentStatus) && !db.reservations.some((v) => v.id === i.itemId),
              )
              .map((i) => i.appointmentId),
          );
          return {
            unitId,
            unitName: unitName(unitId),
            lotIds: lotIds.filter(
              (id) =>
                blocks.some((b) => b.unitId === unitId && b.lot.id === id) ||
                onHand(unitId, id) > 0 ||
                applied(unitId, [id], r.created.at) > 0,
            ),
            onHand: lotIds.reduce((s, id) => s + onHand(unitId, id), 0),
            blocked: blocks.filter((b) => b.unitId === unitId && !b.ended).reduce((s, b) => s + b.dosesRemaining, 0),
            appointmentsAffected: appointments.size,
            appointmentsWithoutDose: withoutDose.size,
            appliedBefore: applied(unitId, lotIds, r.created.at),
          };
        })
        .sort((a, b) => a.unitName.localeCompare(b.unitName, "pt-BR"));
      return C.StockRecallReportSchema.parse({
        recall: {
          id: r.id,
          lotNumber: r.lotNumber,
          vaccineName: r.vaccineName,
          manufacturer: r.manufacturer,
          reason: r.reason,
          active: r.active,
          created: r.created,
          ended: r.ended,
        },
        generatedAt: now(),
        units: rows,
        people: [],
        // As pessoas a avisar: só nas unidades em que a pessoa lê as aplicações E os pacientes.
        peopleRestricted: rows.some(
          (u) =>
            u.appliedBefore > 0 &&
            !(hasAt(session, u.unitId, "applications.read") && hasAt(session, u.unitId, "patients.read")),
        ),
        peopleTruncated: false,
      });
    },

    async attachments(input) {
      await read();
      const q = parse(C.StockAttachmentListQuerySchema, input);
      ownerUnit(q.ownerType, q.ownerId);
      return C.StockAttachmentListSchema.parse({ items: attachmentsOf(db, q.ownerType, q.ownerId) });
    },
    async uploadAttachment(query, file) {
      await read();
      if (!Object.values(ATTACHMENT_PERMISSION).some((p) => session.permissions.includes(p))) fail("access.forbidden");
      const q = parse(C.StockAttachmentUploadQuerySchema, { ...query, fileName: baseName(file.name) });
      // O tipo vem do conteúdo; o tipo declarado precisa ser o mesmo (como a API).
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = bytes.length <= C.STOCK_ATTACHMENT_MAX_BYTES ? sniffAttachmentType(bytes) : null;
      if (!type || type !== file.type) throw attachmentInvalid();
      return tx(() => {
        const unitId = ownerUnit(q.ownerType, q.ownerId);
        if (!hasAt(session, unitId, ATTACHMENT_PERMISSION[q.ownerType])) fail("access.forbidden");
        if (q.ownerType === "disposal" && db.disposals.find((d) => d.id === q.ownerId)?.cancelled)
          fail("stock.disposal_cancelled");
        const files = attachmentsOf(db, q.ownerType, q.ownerId);
        if ((q.document ? C.stockAttachmentsCounted(files) : files).length >= C.STOCK_ATTACHMENTS_PER_OWNER)
          fail("stock.attachment_limit");
        const id = stockId(db);
        db.attachments.push({
          id,
          ownerType: q.ownerType,
          ownerId: q.ownerId,
          fileName: q.fileName,
          contentType: type,
          sizeBytes: bytes.length,
          document: q.document ?? null,
          created: stamp(session),
          unitId,
          bytes,
        });
        return attachmentsOf(db, q.ownerType, q.ownerId).find((a) => a.id === id)!;
      });
    },
    async downloadAttachment(id) {
      await read();
      const a = db.attachments.find((v) => v.id === id);
      if (!a || !hasAt(session, a.unitId, "stock.read")) fail("resource.not_found");
      return { blob: new Blob([a.bytes.slice()], { type: a.contentType }), fileName: a.fileName };
    },
  };
}
