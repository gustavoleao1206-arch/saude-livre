// API fictícia dos boletos vinculados à nota (contratos 0.94.0, ADR-0071). A prévia é a de `@sl/contracts`, a mesma da API;
// aqui só ficam em memória a conferência e o efeito nas contas. A leitura do arquivo não acha nada: os códigos vêm da tela
// (código de barras da página, digitação). As travas, a concorrência e a auditoria têm teste na API.
import * as C from "@sl/contracts";
import type { BoletosData } from "@/features/finance/boletos-data";
import { getSuppliesStore } from "@/mocks/supplies/store";
import {
  atomic,
  authorize,
  cents,
  clone,
  day,
  fail,
  getCommerceStore,
  id,
  money,
  now,
  parse,
  stamp,
  unit,
  version,
  type CommerceStore,
  type Title,
} from "./store";
import { newTitle, plain, refreshTitle, settledCents, titleView } from "./titles";

interface Draft {
  readonly id: string;
  readonly unitId: string;
  targetId: string | null;
  status: C.BoletoDraft["status"];
  version: number;
  files: (C.BoletoDraftFile & { blob: Blob })[];
  rows: C.BoletoPlanRow[];
  targets: C.BoletoDraftTargetValues[];
  outcomes: C.BoletoLinkOutcome[];
  readonly created: C.PersonStamp;
  updated: C.PersonStamp;
}
type Boleto = C.FinanceBoleto & { readonly barcode: string | null };
interface Snapshot {
  readonly id: string;
  readonly gross: string;
  readonly dueOn: string | null;
  readonly paymentCode: string | null;
  readonly status: C.FinanceTitleStatus;
}
interface Operation extends C.FinanceTitleOperation {
  readonly ids: readonly string[];
  readonly before: readonly Snapshot[];
  readonly boletoIds: readonly string[];
}
interface State {
  readonly drafts: Draft[];
  readonly boletos: Boleto[];
  readonly operations: Operation[];
  readonly files: Map<string, Blob>;
}
const states = new WeakMap<CommerceStore, State>();
const stateOf = (db: CommerceStore): State => {
  const found = states.get(db) ?? { drafts: [], boletos: [], operations: [], files: new Map() };
  states.set(db, found);
  return found;
};

/** O objeto sem os campos que só o mock usa. */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

const groupOf = (db: CommerceStore, t: Title) =>
  t.meta?.groupId ? db.titles.filter((o) => o.meta?.groupId === t.meta!.groupId) : [t];
const codeOf = (t: Title) => t.meta?.paymentCode ?? null;
const openOf = (db: CommerceStore, t: Title) => (t.status === "cancelled" ? 0n : cents(t.gross) - settledCents(db, t));
const pagesOf = async (file: Blob) =>
  file.type === "application/pdf"
    ? (new TextDecoder("latin1").decode(await file.arrayBuffer()).match(/\/Type\s*\/Page(?![s\w])/g)?.length ?? 1)
    : 1;

export function createBoletosMock(s: C.SessionContext): BoletosData {
  const db = () => getCommerceStore(s);
  const state = () => stateOf(db());
  const canWrite = (unitId: string) => s.networkPermissions.includes("finance.write") || unitId === s.activeUnitId;
  const supplierCnpj = (t: Title) =>
    t.counterparty?.kind === "supplier"
      ? (getSuppliesStore(s).suppliers.find((o) => o.id === t.counterparty!.id)?.cnpj ?? null)
      : null;

  const planned = (group: readonly Title[]): C.BoletoPlanObligation => {
    const first = group[0]!;
    const views = group.map((t) => titleView(db(), s, t));
    return {
      id: first.id,
      unitId: first.unitId,
      entityCnpj: s.units.find((u) => u.id === first.unitId)?.legalEntityCnpj ?? null,
      supplierCnpj: supplierCnpj(first),
      documentNumber: views[0]!.documentNumber,
      series: null,
      nfeKey: null,
      origin: first.origin,
      recurring: !!first.meta?.recurringPayableId,
      issuedOn: views[0]!.issuedOn,
      titles: group.map((t, i) => {
        const code = codeOf(t);
        const parsed = code ? C.parsePaymentCode(code, day(s, t.unitId)) : null;
        return {
          id: t.id,
          number: t.installment,
          amount: cents(t.gross),
          settled: settledCents(db(), t),
          writtenOff: 0n,
          withheld: cents(views[i]!.withholdingAmount),
          dueOn: t.dueOn,
          status: t.status,
          approvalRequired: views[i]!.approvalRequired,
          version: t.meta?.version ?? 1,
          barcode: parsed?.ok ? parsed.barcode : null,
          boleto: state().boletos.some((b) => b.titleId === t.id && b.status === "active"),
        };
      }),
    };
  };
  const summaryOf = (group: readonly Title[]): C.FinanceObligationSummary => {
    const views = group.map((t) => titleView(db(), s, t));
    const live = views.filter((v) => v.status !== "cancelled");
    const plan = planned(group);
    const dues = live.flatMap((v) => v.dueOn ?? []).sort();
    const total = (pick: (v: C.FinanceTitle) => string) => money(live.reduce((sum, v) => sum + cents(pick(v)), 0n));
    return {
      id: plan.id,
      unitId: plan.unitId,
      unitName: views[0]!.unitName,
      counterparty: views[0]!.counterparty,
      counterpartyCnpj: plan.supplierCnpj,
      origin: plan.origin,
      documentNumber: plan.documentNumber,
      series: null,
      issuedOn: plan.issuedOn,
      amount: total((v) => v.amount),
      openAmount: total((v) => v.openAmount),
      settledAmount: total((v) => v.settledAmount),
      status: C.obligationStatus(plan.titles),
      approvalRequired: live.some((v) => v.approvalRequired),
      parcels: live.length,
      parcelsWithBoleto: plan.titles.filter((t) => t.status !== "cancelled" && (t.boleto || t.barcode)).length,
      firstDueOn: dues[0] ?? null,
      lastDueOn: dues.at(-1) ?? null,
    };
  };
  const groups = () => {
    const seen = new Set<string>();
    return db()
      .titles.filter(
        (t) => t.direction === "payable" && !["acquirer_debit", "sale_credit", "refund"].includes(t.origin),
      )
      .flatMap((t) => {
        const key = t.meta?.groupId ?? t.id;
        if (seen.has(key)) return [];
        seen.add(key);
        return [groupOf(db(), t)];
      });
  };
  const groupById = (titleId: string) =>
    groups().find((g) => g.some((t) => t.id === titleId)) ?? fail("resource.not_found");
  const labelOf = (group: readonly Title[]) => {
    const o = summaryOf(group);
    return `${o.counterparty.name}${o.documentNumber ? ` · ${o.documentNumber}` : ""}`;
  };

  const planOf = (d: Draft) => {
    const reachable = groups().filter((g) => canWrite(g[0]!.unitId));
    const canonical = (titleId: string | null) =>
      titleId === null ? null : (reachable.find((g) => g.some((t) => t.id === titleId))?.[0]!.id ?? null);
    const obligations = reachable.map(planned);
    const plan = C.planBoletoLinks({
      rows: d.rows.map((r) => ({ ...r, targetId: canonical(r.targetId) })),
      obligations,
      unitId: d.unitId,
      targetId: canonical(d.targetId),
      targets: d.targets,
      links: reachable.flatMap((g) =>
        planned(g).titles.flatMap((t) =>
          t.barcode && t.status !== "cancelled"
            ? [{ barcode: t.barcode, obligationId: g[0]!.id, label: labelOf(g), boleto: t.boleto }]
            : [],
        ),
      ),
      ended: new Set(state().boletos.flatMap((b) => (b.status !== "active" && b.barcode ? [b.barcode] : []))),
      today: day(s, d.unitId),
    });
    return plan;
  };
  const view = (d: Draft): C.BoletoDraft => {
    const plan = planOf(d);
    return parse(C.BoletoDraftSchema, {
      id: d.id,
      unitId: d.unitId,
      unitName: s.units.find((u) => u.id === d.unitId)!.name,
      status: d.status,
      version: d.version,
      target: d.targetId ? summaryOf(groupById(d.targetId)) : null,
      files: d.files.map((f) => omit(f, "blob")),
      targets: d.targets,
      ...C.describeBoletoPlan(plan, (key) => summaryOf(groupById(key)), d.files),
      imageReading: false,
      planKey: plan.signature.slice(0, 40) + String(plan.signature.length),
      created: d.created,
      updated: d.updated,
      outcomes: d.outcomes,
    });
  };
  const find = (draftId: string) => {
    const d = state().drafts.find((o) => o.id === draftId);
    return d && canWrite(d.unitId) ? d : fail("resource.not_found");
  };
  const lock = (draftId: string, v: number) => {
    const d = find(draftId);
    if (d.status !== "open") fail("finance.boleto_draft_closed");
    version(d, { version: v });
    return d;
  };
  const touch = (d: Draft) => {
    d.version++;
    d.updated = stamp(s);
    return clone(view(d));
  };

  const photo = (group: readonly Title[]): Snapshot[] =>
    group.map((t) => ({ id: t.id, gross: t.gross, dueOn: t.dueOn, paymentCode: codeOf(t), status: t.status }));
  /** Muda a parcela sem mexer na aprovação de propósito: valor novo pede outra aprovação, como na API. */
  const write = (t: Title, changes: { amount?: bigint; dueOn?: string | null; paymentCode?: string | null }) => {
    const m = t.meta!;
    if (changes.amount !== undefined && changes.amount !== cents(t.gross)) {
      t.gross = money(changes.amount);
      t.net = t.gross;
      t.amountChangedBy = s.user.id;
      m.approved = null;
      if (t.status === "approved") t.status = "open";
    }
    if (changes.dueOn !== undefined) t.dueOn = m.dueOn = changes.dueOn;
    if (changes.paymentCode !== undefined) m.paymentCode = changes.paymentCode;
    refreshTitle(db(), t);
  };
  const renumber = (group: readonly Title[]) => {
    const live = group.filter((t) => t.status !== "cancelled");
    live
      .sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999"))
      .forEach((t, i) => {
        t.installment = i + 1;
        t.meta!.installment = i + 1;
        t.meta!.installments = live.length;
      });
  };
  const addParcel = (from: Title, amount: bigint, dueOn: string | null, paymentCode: string | null) => {
    const m = from.meta!;
    m.groupId ??= id();
    const base = omit(m, "settlements");
    const created = newTitle(db(), s, {
      ...base,
      id: id(),
      settlements: [],
      amount: money(amount),
      settledAmount: "0.00",
      openAmount: money(amount),
      status: from.status === "to_review" ? "to_review" : "open",
      approved: null,
      dueOn,
      paymentCode,
      version: 1,
    });
    created.amountChangedBy = s.user.id;
    return created;
  };
  const record = (
    group: readonly Title[],
    before: readonly Snapshot[],
    kind: C.TitleOperationKind,
    boletos: readonly Boleto[],
    reason: string | null,
  ): Operation => {
    const live = group.filter((t) => t.status !== "cancelled");
    const op: Operation = {
      id: id(),
      kind,
      recorded: stamp(s),
      reason,
      boletos: boletos.length,
      parcelsBefore: before.filter((b) => b.status !== "cancelled").length,
      parcelsAfter: live.length,
      balance: money(live.reduce((sum, t) => sum + openOf(db(), t), 0n)),
      undoneAt: null,
      canUndo: false,
      ids: group.map((t) => t.id),
      before,
      boletoIds: boletos.map((b) => b.id),
    };
    state().operations.unshift(op);
    return op;
  };
  const obligationView = (titleId: string): C.FinanceObligation => {
    const group = groupById(titleId);
    const summary = summaryOf(group);
    const live = group.filter((t) => t.status !== "cancelled").sort((a, b) => a.installment - b.installment);
    const covered = (t: Title) =>
      !!codeOf(t) || state().boletos.some((b) => b.titleId === t.id && b.status === "active");
    const free = live.filter((t) => !covered(t)).reduce((sum, t) => sum + openOf(db(), t), 0n);
    const write = canWrite(group[0]!.unitId) && s.permissions.includes("finance.write");
    const operations = state().operations.filter((op) => op.ids.some((key) => group.some((t) => t.id === key)));
    const last = operations.find((op) => op.kind !== "undo" && !op.undoneAt);
    const strip = (b: Boleto): C.FinanceBoleto => omit(b, "barcode");
    return parse(C.FinanceObligationSchema, {
      summary,
      parcels: live.map((t) => {
        const boleto = state().boletos.find((b) => b.titleId === t.id && b.status === "active");
        return {
          title: parse(C.FinanceTitleListItemSchema, titleView(db(), s, t)),
          state: openOf(db(), t) <= 0n ? "paid" : covered(t) ? "with_boleto" : "without_boleto",
          boleto: boleto ? strip(boleto) : null,
        };
      }),
      withBoleto: money(cents(summary.openAmount) - free),
      withoutBoleto: money(free),
      canSchedule: write && free > 0n && C.FINANCE_TITLE_EDITABLE_ORIGINS.some((o) => o === summary.origin),
      canLink: write && free > 0n,
      endedBoletos: state()
        .boletos.filter((b) => b.status !== "active" && group.some((t) => t.id === b.titleId))
        .map(strip),
      operations: operations.map((op) => ({
        ...omit(op, "ids", "before", "boletoIds"),
        canUndo: write && op.id === last?.id && summary.settledAmount === "0.00",
      })),
      drafts: state()
        .drafts.filter((d) => d.status === "open" && d.targetId && group.some((t) => t.id === d.targetId))
        .map((d) => ({ id: d.id, updated: d.updated })),
      similar: groups()
        .filter(
          (g) =>
            g[0]!.id !== group[0]!.id &&
            g[0]!.counterparty?.name === group[0]!.counterparty?.name &&
            C.sameDocumentNumber(titleView(db(), s, g[0]!).documentNumber, summary.documentNumber),
        )
        .map(summaryOf),
    });
  };
  const endBoleto = (b: Boleto, status: C.BoletoStatus, reason: string) => {
    b.status = status;
    b.ended = { ...stamp(s), reason };
  };

  return {
    async drafts(unitId) {
      await authorize(s, "finance.write");
      return state()
        .drafts.filter((d) => d.status === "open" && d.unitId === unitId && canWrite(unitId))
        .map((d) => ({
          id: d.id,
          unitId: d.unitId,
          unitName: s.units.find((u) => u.id === d.unitId)!.name,
          boletos: d.rows.length,
          files: d.files.length,
          targetId: d.targetId,
          targetLabel: d.targetId ? labelOf(groupById(d.targetId)) : null,
          updated: d.updated,
        }));
    },
    async draft(draftId) {
      await authorize(s, "finance.write");
      return clone(view(find(draftId)));
    },
    async create(input) {
      await authorize(s, "finance.write");
      const v = parse(C.BoletoDraftCreateRequestSchema, input);
      unit(s, v.unitId, "finance.write");
      const target = v.targetId ? groupById(v.targetId)[0]!.id : null;
      const open = state().drafts.find(
        (d) =>
          d.status === "open" &&
          (target ? d.targetId === target : d.targetId === null && d.version === 1 && d.unitId === v.unitId),
      );
      if (open) return clone(view(open));
      const d: Draft = {
        id: id(),
        unitId: v.unitId,
        targetId: target,
        status: "open",
        version: 1,
        files: [],
        rows: [],
        targets: [],
        outcomes: [],
        created: stamp(s),
        updated: stamp(s),
      };
      state().drafts.push(d);
      return clone(view(d));
    },
    async update(draftId, input) {
      await authorize(s, "finance.write");
      const v = parse(C.BoletoDraftUpdateRequestSchema, input);
      const d = lock(draftId, v.version);
      d.targetId = v.targetId;
      const before = new Map(d.rows.map((r) => [r.id, r.read]));
      d.rows = v.rows.map((r) => ({
        ...r,
        read: before.get(r.id) ?? { ...C.NO_BOLETO_READINGS, pages: r.page ? [r.page] : [] },
      }));
      d.targets = v.targets;
      return touch(d);
    },
    async addFile(draftId, file) {
      await authorize(s, "finance.write");
      const pages = await pagesOf(file);
      const d = find(draftId);
      if (d.status !== "open") fail("finance.boleto_draft_closed");
      if (d.files.some((f) => f.fileName === file.name && f.sizeBytes === file.size)) return clone(view(d));
      d.files.push({
        id: id(),
        fileName: file.name,
        contentType: C.BOLETO_DRAFT_FILE_TYPES.find((t) => t === file.type) ?? "application/pdf",
        sizeBytes: Math.max(1, file.size),
        pages,
        pagesRead: 0,
        storedIn: null,
        blob: file,
      });
      return touch(d);
    },
    async removeFile(draftId, fileId, v) {
      await authorize(s, "finance.write");
      const d = lock(draftId, v);
      d.files = d.files.filter((f) => f.id !== fileId);
      d.rows = d.rows.filter((r) => r.fileId !== fileId);
      return touch(d);
    },
    async file(draftId, fileId) {
      await authorize(s, "finance.write");
      return find(draftId).files.find((f) => f.id === fileId)?.blob ?? fail("resource.not_found");
    },
    async discard(draftId, v) {
      await authorize(s, "finance.write");
      const d = lock(draftId, v);
      d.status = "discarded";
      d.files = [];
      d.rows = [];
      return touch(d);
    },
    async confirm(draftId, input) {
      await authorize(s, "finance.write");
      const v = parse(C.BoletoDraftConfirmRequestSchema, input);
      const d = find(draftId);
      if (d.status === "done") return clone(view(d));
      lock(draftId, v.version);
      if (view(d).planKey !== v.planKey) fail("finance.preview_changed");
      const wanted = planOf(d).groups.filter((g) => v.targetIds.includes(g.obligation.id));
      if (wanted.length !== v.targetIds.length || wanted.some((g) => g.state !== "ready"))
        fail("finance.boleto_pending");
      const linked = new Set<string>();
      for (const g of wanted) {
        const made: Boleto[] = [];
        const before = photo(groupById(g.obligation.id));
        atomic(db(), () => {
          const group = groupById(g.obligation.id);
          for (const closed of g.closed) {
            const t = group.find((o) => o.id === closed)!;
            write(t, { amount: settledCents(db(), t) });
          }
          for (const step of g.steps) {
            const r = g.rows.find((o) => o.row.id === step.rowId);
            const code = r?.digitableLine ?? null;
            const t = group.find((o) => o.id === step.titleId);
            const changes = { dueOn: step.dueOn, ...(code ? { paymentCode: code } : {}) };
            let titleId = t?.id;
            if (t) write(t, step.attach ? changes : { ...changes, amount: step.amount });
            else
              titleId = addParcel(
                group.find((o) => o.id === step.fromId)!,
                step.amount,
                step.dueOn,
                code,
              ).id;
            if (!r) continue;
            linked.add(r.row.id);
            made.push({
              id: id(),
              titleId: titleId!,
              status: "active",
              barcode: r.barcode,
              codeTail: code?.slice(-6) ?? null,
              bankCode: r.bankCode,
              amount: money(r.amount!),
              dueOn: r.dueOn!,
              principal: money(r.principal!),
              interest: r.row.interest,
              fine: r.row.fine,
              discount: r.row.discount,
              withheld: r.row.withheld,
              differenceReason: r.row.differenceReason,
              beneficiaryName: r.row.beneficiaryName,
              beneficiaryCnpj: r.row.beneficiaryCnpj,
              nossoNumero: r.row.nossoNumero,
              documentRef: r.row.documentRef,
              parcelLabel: r.row.parcelLabel,
              attachmentId: null,
              page: r.row.page,
              source: r.row.source,
              identification: g.identification,
              linked: stamp(s),
              ended: null,
            });
          }
          for (const removed of g.removed) {
            const t = group.find((o) => o.id === removed)!;
            t.status = "cancelled";
            t.meta!.cancelled = { ...stamp(s), reason: "Saldo distribuído nos boletos" };
          }
          renumber(groupById(g.obligation.id));
          return null;
        });
        state().boletos.push(...made);
        const group = groupById(g.obligation.id);
        const op = record(
          group,
          before,
          "link",
          made,
          d.targets.find((t) => t.targetId === g.obligation.id)?.reason ?? null,
        );
        d.outcomes.push({
          operationId: op.id,
          target: summaryOf(group),
          boletos: made.length,
          balance: op.balance,
          withoutBoleto: obligationView(group[0]!.id).withoutBoleto,
          approval: g.approval,
        });
      }
      d.rows = d.rows.filter((r) => !linked.has(r.id));
      if (!d.rows.some((r) => !r.excluded)) d.status = "done";
      return touch(d);
    },
    async targets(input) {
      await authorize(s, "finance.write");
      const v = parse(C.BoletoTargetSearchRequestSchema, input);
      const text = plain(v.search);
      const digits = v.search.replace(/\D/g, "");
      return groups()
        .filter((g) => g[0]!.unitId === v.unitId)
        .map((g) => summaryOf(g))
        .filter(
          (o) =>
            plain(o.counterparty.name).includes(text) ||
            C.sameDocumentNumber(o.documentNumber, v.search) ||
            (digits.length >= 8 && !!o.counterpartyCnpj?.includes(digits)),
        )
        .map((target) => ({
          target,
          reasons: C.sameDocumentNumber(target.documentNumber, v.search) ? (["same_document_number"] as const) : [],
          selectable: cents(target.openAmount) > 0n,
        }))
        .map((c) => parse(C.BoletoCandidateSchema, c));
    },
    async obligation(titleId) {
      await authorize(s, "finance.read");
      return clone(obligationView(titleId));
    },
    async schedule(titleId, input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceTitleScheduleRequestSchema, input);
      const before = photo(groupById(titleId));
      const current = obligationView(titleId);
      if (v.versions.some((o) => current.parcels.find((p) => p.title.id === o.titleId)?.title.version !== o.version))
        fail("finance.preview_changed");
      if (v.parcels.reduce((sum, p) => sum + cents(p.amount), 0n) !== cents(current.withoutBoleto))
        fail("finance.schedule_total");
      atomic(db(), () => {
        const group = groupById(titleId);
        const free = group.filter((t) =>
          current.parcels.some((p) => p.title.id === t.id && p.state === "without_boleto"),
        );
        const whole = free.filter((t) => settledCents(db(), t) === 0n);
        for (const t of free.filter((o) => !whole.includes(o))) write(t, { amount: settledCents(db(), t) });
        v.parcels.forEach((p, i) => {
          if (whole[i]) write(whole[i], { amount: cents(p.amount), dueOn: p.dueOn });
          else addParcel(free[0]!, cents(p.amount), p.dueOn, null);
        });
        for (const t of whole.slice(v.parcels.length)) {
          t.status = "cancelled";
          t.meta!.cancelled = { ...stamp(s), reason: "Saldo refeito em outras parcelas" };
        }
        renumber(groupById(titleId));
        return null;
      });
      record(groupById(titleId), before, "schedule", [], null);
      return clone(obligationView(titleId));
    },
    async undo(operationId, input) {
      await authorize(s, "finance.write");
      const { reason } = parse(C.FinanceTitleOperationUndoRequestSchema, input);
      const op = state().operations.find((o) => o.id === operationId) ?? fail("resource.not_found");
      const titleId = op.before[0]!.id;
      const before = photo(groupById(titleId));
      atomic(db(), () => {
        for (const t of groupById(titleId)) {
          const old = op.before.find((b) => b.id === t.id);
          if (!old) {
            t.status = "cancelled";
            t.meta!.cancelled = { ...stamp(s), reason };
            t.meta!.paymentCode = null;
            continue;
          }
          if (t.status === "cancelled" && old.status !== "cancelled") {
            t.status = old.status;
            t.meta!.cancelled = null;
          }
          write(t, { amount: cents(old.gross), dueOn: old.dueOn, paymentCode: old.paymentCode });
        }
        renumber(groupById(titleId));
        return null;
      });
      for (const b of state().boletos.filter((o) => op.boletoIds.includes(o.id))) endBoleto(b, "undone", reason);
      op.undoneAt = now();
      record(groupById(titleId), before, "undo", [], reason);
      return clone(obligationView(titleId));
    },
    async removeBoleto(boletoId, input) {
      await authorize(s, "finance.write");
      const { reason } = parse(C.FinanceBoletoRemovalRequestSchema, input);
      const b = state().boletos.find((o) => o.id === boletoId) ?? fail("resource.not_found");
      const before = photo(groupById(b.titleId));
      atomic(db(), () => {
        write(
          groupById(b.titleId).find((t) => t.id === b.titleId)!,
          { paymentCode: null },
        );
        return null;
      });
      endBoleto(b, "undone", reason);
      record(groupById(b.titleId), before, "remove", [b], reason);
      return clone(obligationView(b.titleId));
    },
    async replaceBoleto(boletoId, input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceBoletoReplacementRequestSchema, input);
      const b = state().boletos.find((o) => o.id === boletoId) ?? fail("resource.not_found");
      const code = C.parsePaymentCode(v.paymentCode, day(s));
      if (!code.ok) fail("validation_failed", "paymentCode");
      if (code.dueOn && code.dueOn !== v.dueOn && !v.dueConfirmed) fail("validation_failed", "dueOn");
      const amount = cents(code.amount ?? v.amount ?? "0");
      const principal = amount - cents(v.interest) - cents(v.fine) + cents(v.discount) + cents(v.withheld);
      if (principal !== cents(b.principal)) fail("validation_failed", "amount");
      const before = photo(groupById(b.titleId));
      atomic(db(), () => {
        write(
          groupById(b.titleId).find((t) => t.id === b.titleId)!,
          { paymentCode: code.digitableLine, dueOn: v.dueOn },
        );
        return null;
      });
      endBoleto(b, "replaced", v.reason);
      const next: Boleto = {
        ...b,
        id: id(),
        status: "active",
        barcode: code.barcode,
        codeTail: code.digitableLine.slice(-6),
        bankCode: code.bankCode,
        amount: money(amount),
        dueOn: v.dueOn,
        interest: v.interest,
        fine: v.fine,
        discount: v.discount,
        withheld: v.withheld,
        linked: stamp(s),
        ended: null,
      };
      state().boletos.push(next);
      record(groupById(b.titleId), before, "replace", [next], v.reason);
      return clone(obligationView(b.titleId));
    },
  };
}
