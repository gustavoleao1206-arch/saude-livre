import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { StockData } from "@/features/stock/data";
import { fail, now, parse, type SuppliesStore } from "./store";
import { hasAt, stamp, stockId, type StockState } from "./stock-state";

export type MockReceiptDraft = C.StockReceiptDraftCreateRequestParsed & {
  id: string;
  version: number;
  started: C.PersonStamp;
  updated: C.PersonStamp;
};

type DraftsData = Pick<
  StockData,
  "receiptDrafts" | "receiptDraft" | "createReceiptDraft" | "updateReceiptDraft" | "discardReceiptDraft"
>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * O envio repetido com a mesma `Idempotency-Key` devolve a primeira resposta, como a API: o mesmo corpo repete o
 * resultado, e outro corpo com a mesma chave é recusado.
 */
export function replayable<T>(db: StockState, scope: string, key: string | undefined, input: unknown, run: () => T): T {
  if (!key) return run();
  const id = `${scope}:${key}`,
    body = JSON.stringify(input);
  const sent = db.idempotency[id];
  if (sent) {
    if (sent.body !== body) fail("conflict.idempotency");
    return structuredClone(sent.result) as T;
  }
  const result = run();
  db.idempotency[id] = { body, result: structuredClone(result) };
  return result;
}

/** A entrada confirmada encerra a conferência da mesma nota na unidade. */
export function endReceiptDraft(db: StockState, unitId: string, accessKey: string) {
  db.receiptDrafts = db.receiptDrafts.filter(
    (d) => d.unitId !== unitId || C.receiptDraftHeader(d.form).invoiceKey !== accessKey,
  );
}

export function createReceiptDraftsMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
  latency: () => number,
): DraftsData {
  const canResume = (d: MockReceiptDraft) =>
    hasAt(session, d.unitId, "stock.receive") &&
    (d.started.userId === session.user.id || hasAt(session, d.unitId, "stock.costs.read"));
  const received = (key: string) => db.receipts.find((r) => !r.reversed && r.invoice.accessKey === key);
  function summary(d: MockReceiptDraft): C.StockReceiptDraftSummary {
    const { invoiceKey: _key, ...header } = C.receiptDraftHeader(d.form);
    void _key;
    const supplier = supplies.suppliers.find((s) => s.cnpj === header.issuerCnpj);
    const seesTotal = d.started.userId === session.user.id || hasAt(session, d.unitId, "stock.costs.read");
    return C.StockReceiptDraftSummarySchema.parse({
      id: d.id,
      unitId: d.unitId,
      ...header,
      total: seesTotal ? header.total : null,
      supplierName: supplier ? (supplier.tradeName ?? supplier.corporateName) : (d.source?.issuerName ?? ""),
      pendingCount: Math.min(d.pendingCount, header.itemCount),
      canResume: canResume(d),
      started: d.started,
      updated: d.updated,
      version: d.version,
    });
  }
  const full = (d: MockReceiptDraft): C.StockReceiptDraft =>
    structuredClone(
      C.StockReceiptDraftSchema.parse({ ...summary(d), source: d.source, fromXml: d.fromXml, form: d.form }),
    );
  function resumable(id: string) {
    const d = db.receiptDrafts.find((v) => v.id === id);
    if (!d || !hasAt(session, d.unitId, "stock.read")) fail("resource.not_found");
    if (!canResume(d!)) fail("access.forbidden");
    return d!;
  }
  function assertFree(unitId: string, key: string | null, except?: string) {
    if (!key) return;
    const receipt = received(key);
    if (receipt)
      throw new ProblemError(
        problemFromCode("stock.receipt_duplicate", {
          ...(hasAt(session, receipt.unitId, "stock.read") ? { existingId: receipt.id } : {}),
        }),
      );
    const open = db.receiptDrafts.find(
      (d) => d.id !== except && d.unitId === unitId && C.receiptDraftHeader(d.form).invoiceKey === key,
    );
    if (open)
      throw new ProblemError(
        problemFromCode("stock.receipt_draft_exists", canResume(open) ? { existingId: open.id } : {}),
      );
  }
  return {
    async receiptDrafts(input) {
      await wait(latency());
      const q = parse(C.StockReceiptDraftListQuerySchema, input);
      if (!hasAt(session, q.unitId, "stock.read")) fail("access.forbidden");
      return C.StockReceiptDraftListSchema.parse({
        items: db.receiptDrafts
          .filter((d) => d.unitId === q.unitId)
          .filter((d) => {
            const key = C.receiptDraftHeader(d.form).invoiceKey;
            return !key || !received(key);
          })
          .sort((a, b) => b.updated.at.localeCompare(a.updated.at) || b.id.localeCompare(a.id))
          .map(summary),
      });
    },
    async receiptDraft(id) {
      await wait(latency());
      return full(resumable(id));
    },
    async createReceiptDraft(input, key) {
      await wait(latency());
      const data = parse(C.StockReceiptDraftCreateRequestSchema, input);
      if (!hasAt(session, data.unitId, "stock.receive")) fail("access.forbidden");
      return replayable(db, "receipt-draft", key, data, () => {
        assertFree(data.unitId, C.receiptDraftHeader(data.form).invoiceKey);
        const draft: MockReceiptDraft = {
          ...structuredClone(data),
          id: stockId(db),
          version: 1,
          started: stamp(session),
          updated: stamp(session),
        };
        db.receiptDrafts.push(draft);
        return full(draft);
      });
    },
    async updateReceiptDraft(id, input) {
      await wait(latency());
      const data = parse(C.StockReceiptDraftUpdateRequestSchema, input);
      const draft = resumable(id);
      if (draft.version !== data.version) fail("resource.version_conflict");
      assertFree(draft.unitId, C.receiptDraftHeader(data.form).invoiceKey, id);
      Object.assign(draft, {
        form: structuredClone(data.form),
        pendingCount: data.pendingCount,
        version: draft.version + 1,
        updated: { ...stamp(session), at: now() },
      });
      return full(draft);
    },
    async discardReceiptDraft(id, version) {
      await wait(latency());
      const draft = resumable(id);
      if (draft.version !== version) fail("resource.version_conflict");
      db.receiptDrafts = db.receiptDrafts.filter((d) => d !== draft);
    },
  };
}
