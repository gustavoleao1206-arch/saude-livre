import * as C from "@sl/contracts";
import type { PurchasesData } from "@/features/purchases/data";
import {
  authorize,
  fail,
  getSuppliesStore,
  memberships,
  noChanges,
  now,
  paginate,
  parse,
  today,
  touch,
  version,
} from "./store";
export function createPurchasesMock(session: C.SessionContext): PurchasesData {
  const db = getSuppliesStore(session);
  const read = () => authorize(session, "purchases.read");
  const write = async () => {
    await read();
    await authorize(session, "purchases.write");
  };
  const settings = () => authorize(session, "admin.settings.manage", true);
  const hasAt = (id: string, code: C.PermissionCode) =>
    session.units.some((u) => u.id === id) &&
    (id === session.activeUnitId ? session.permissions : session.networkPermissions).includes(code);
  const canUnit = (id: string) => hasAt(id, "purchases.read");
  const unit = (id: string) => {
    if (!canUnit(id)) fail("resource.not_found");
    return session.units.find((u) => u.id === id)!;
  };
  const find = (id: string) => {
    const order = db.orders.find((o) => o.id === id) ?? fail("resource.not_found");
    unit(order.unitId);
    return order;
  };
  const stamp = (): C.PersonStamp => ({ userId: session.user.id, name: session.user.name, at: now() });
  function limit(order: C.PurchaseOrder): string | null | undefined {
    const roles = memberships(session).filter((m) => m.unitId === null || m.unitId === order.unitId);
    const limits = db.limits.filter(
      (l) => l.configured && roles.some((m) => m.roleId === l.roleId && (l.scope === "unit" || m.unitId === null)),
    );
    if (limits.some((l) => l.maxTotal === null)) return null;
    return limits.reduce<string | undefined>(
      (max, l) => (max === undefined || C.moneyToCents(l.maxTotal!) > C.moneyToCents(max) ? l.maxTotal! : max),
      undefined,
    );
  }
  const isAuthor = (order: C.PurchaseOrder) =>
    [order.created.userId, order.submitted?.userId, ...order.editorIds].includes(session.user.id);
  function blocked(order: C.PurchaseOrder): C.PurchaseOrder["approvalBlockedBy"] {
    if (order.status !== "submitted") return null;
    if (!hasAt(order.unitId, "purchases.approve")) return "no_permission";
    if ([order.created.userId, order.submitted?.userId, ...order.editorIds].includes(session.user.id)) return "author";
    const max = limit(order);
    if (max === undefined) return "no_limit_configured";
    if (max !== null && C.moneyToCents(order.total) > C.moneyToCents(max)) return "over_limit";
    return null;
  }
  function view(order: C.PurchaseOrder): C.PurchaseOrder {
    const approvalBlockedBy = blocked(order);
    const max = limit(order);
    const sum = db.orders
      .filter(
        (o) =>
          o.supplier.id === order.supplier.id &&
          o.unitId === order.unitId &&
          ["submitted", "approved", "sent", "partially_received", "received", "closed"].includes(o.status) &&
          Date.parse(o.created.at) >= Date.parse(now()) - C.SPLIT_ORDER_WINDOW_DAYS * 86400000,
      )
      .reduce((n, o) => n + C.moneyToCents(o.total), 0n);
    return C.PurchaseOrderSchema.parse({
      ...order,
      approvalBlockedBy,
      supplier: (() => {
        const s = db.suppliers.find((s) => s.id === order.supplier.id)!;
        return { id: s.id, name: s.tradeName ?? s.corporateName, cnpj: s.cnpj };
      })(),
      splitOrderWarning:
        order.status === "submitted" &&
        hasAt(order.unitId, "purchases.approve") &&
        max !== undefined &&
        max !== null &&
        C.moneyToCents(order.total) <= C.moneyToCents(max) &&
        sum > C.moneyToCents(max),
      allowedActions: C.PURCHASE_ORDER_ACTIONS.filter(
        (action) =>
          C.canApplyPurchaseAction(order.status, action) &&
          (action === "approve"
            ? hasAt(order.unitId, "purchases.approve") && approvalBlockedBy === null
            : action === "reject"
              ? hasAt(order.unitId, "purchases.approve") && !isAuthor(order)
              : hasAt(order.unitId, "purchases.write")),
      ),
    });
  }
  function supplier(id: string) {
    const s = db.suppliers.find((s) => s.id === id) ?? fail("validation_failed", "supplierId");
    if (s.status !== "active") fail("supplier.inactive", "supplierId");
    if (C.isSupplierLicenseBlocking(C.supplierLicenseStatus(s.licenseValidUntil, today(session))))
      fail("supplier.license_expired", "supplierId");
    return { id: s.id, name: s.tradeName ?? s.corporateName, cnpj: s.cnpj };
  }
  function items(input: C.PurchaseOrderCreateRequest["items"]): C.PurchaseOrderItem[] {
    return input.map((item, index) => {
      const p = db.products.find((p) => p.id === item.productId);
      if (!p) fail("validation_failed", `items.${index}.productId`);
      if (p.status !== "active" || db.vaccines.find((v) => v.id === p.vaccineId)?.status !== "active")
        fail("catalog.product_inactive", `items.${index}.productId`);
      const dosesPerPack = p.dosesPerVial * p.vialsPerPack;
      const lineTotal = C.centsToMoney(C.lineTotalCents(item.packs, item.packPrice));
      if (!C.MoneyValueSchema.safeParse(lineTotal).success) fail("validation_failed", `items.${index}.packPrice`);
      return C.PurchaseOrderItemSchema.parse({
        id: crypto.randomUUID(),
        productId: p.id,
        vaccineName: db.vaccines.find((v) => v.id === p.vaccineId)!.name,
        productName: p.tradeName,
        manufacturer: p.manufacturer,
        packs: item.packs,
        packPrice: C.ticksToUnitPrice(C.unitPriceToTicks(item.packPrice)),
        dosesPerPack,
        doses: item.packs * dosesPerPack,
        receivedDoses: 0,
        lineTotal,
      });
    });
  }
  function total(lines: C.PurchaseOrderItem[]) {
    const value = C.centsToMoney(lines.reduce((sum, line) => sum + C.lineTotalCents(line.packs, line.packPrice), 0n));
    if (!C.MoneyValueSchema.safeParse(value).success) fail("validation_failed", "items");
    return value;
  }
  function lock(lines: C.PurchaseOrderItem[]) {
    for (const line of lines) {
      const p = db.products.find((p) => p.id === line.productId)!;
      if (!p.locked) {
        p.locked = true;
      }
    }
  }
  async function transition(
    id: string,
    action: C.PurchaseOrderAction,
    input: C.PurchaseOrderTransitionRequest | C.PurchaseOrderReasonRequest,
  ) {
    await read();
    await authorize(session, ["approve", "reject"].includes(action) ? "purchases.approve" : "purchases.write");
    const data = ["reject", "cancel", "close"].includes(action)
      ? parse(C.PurchaseOrderReasonRequestSchema, input)
      : parse(C.PurchaseOrderTransitionRequestSchema, input);
    const order = find(id);
    if (!hasAt(order.unitId, ["approve", "reject"].includes(action) ? "purchases.approve" : "purchases.write"))
      fail("access.forbidden");
    version(order, data);
    if (!C.canApplyPurchaseAction(order.status, action)) fail("purchase.invalid_transition");
    if (["approve", "reject"].includes(action)) {
      const reason = blocked(order);
      if (reason === "author") fail("purchase.self_approval");
      if (action === "approve" && reason === "over_limit") fail("purchase.over_limit");
      if (action === "approve" && reason === "no_limit_configured") fail("purchase.no_limit_configured");
      if (reason === "no_permission") fail("access.forbidden");
    }
    if (action === "submit" || action === "approve") supplier(order.supplier.id);
    order.status = C.PURCHASE_ORDER_TRANSITIONS[action].to;
    const actor = stamp();
    if (action === "submit") {
      order.submitted = actor;
    }
    if (action === "approve") order.approved = actor;
    if (action === "send") order.sent = actor;
    if ("reason" in data && typeof data.reason === "string") {
      const reason = { ...actor, reason: data.reason };
      if (action === "reject") {
        order.lastRejection = reason;
        const submitter = order.submitted?.userId;
        if (submitter && submitter !== order.created.userId && !order.editorIds.includes(submitter))
          order.editorIds.push(submitter);
      }
      if (action === "cancel") order.cancelled = reason;
      if (action === "close") order.closed = reason;
    }
    touch(order);
    return view(order);
  }
  return {
    async list(input) {
      await read();
      const q = parse(C.PurchaseOrderListQuerySchema, input);

      const rows = db.orders
        .filter((o) => canUnit(o.unitId))
        .map(view)
        .filter((o) => {
          const createdOn = new Intl.DateTimeFormat("en-CA", {
            timeZone: session.units.find((u) => u.id === session.activeUnitId)!.timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date(o.created.at));
          return (
            (!q.status || o.status === q.status) &&
            (!q.unitId || o.unitId === q.unitId) &&
            (!q.supplierId || o.supplier.id === q.supplierId) &&
            (!q.from || createdOn >= q.from) &&
            (!q.to || createdOn <= q.to) &&
            (q.awaitingMyApproval !== "true" || o.allowedActions.includes("approve"))
          );
        })
        .sort((a, b) => b.number - a.number)
        .map((o) =>
          C.PurchaseOrderListItemSchema.parse({
            ...o,
            itemCount: o.items.length,
            createdAt: o.created.at,
            awaitingMyApproval: o.allowedActions.includes("approve"),
          }),
        );
      return paginate(rows, q);
    },
    async get(id) {
      await read();
      return view(find(id));
    },
    async create(input) {
      await read();
      await authorize(session, "purchases.write");
      const data = parse(C.PurchaseOrderCreateRequestSchema, input);
      if (
        !canUnit(data.unitId) ||
        !(data.unitId === session.activeUnitId ? session.permissions : session.networkPermissions).includes(
          "purchases.write",
        )
      )
        fail("validation_failed", "unitId");
      const buyer = unit(data.unitId);
      const seller = supplier(data.supplierId);
      const lines = items(data.items);
      const order = C.PurchaseOrderSchema.parse({
        id: crypto.randomUUID(),
        number: Math.max(0, ...db.orders.map((o) => o.number)) + 1,
        unitId: buyer.id,
        unitName: buyer.name,
        buyerCnpj: buyer.legalEntityCnpj,
        supplier: seller,
        status: "draft",
        total: total(lines),
        notes: data.notes,
        expectedOn: data.expectedOn,
        items: lines,
        created: stamp(),
        editorIds: [],
        submitted: null,
        approved: null,
        lastRejection: null,
        sent: null,
        cancelled: null,
        closed: null,
        allowedActions: [],
        approvalBlockedBy: null,
        splitOrderWarning: false,
        version: 1,
        updatedAt: now(),
      });
      db.orders.push(order);
      lock(lines);
      return view(order);
    },
    async update(id, input) {
      await write();
      const data = parse(C.PurchaseOrderUpdateRequestSchema, input);
      const order = find(id);
      if (!hasAt(order.unitId, "purchases.write")) fail("access.forbidden");
      version(order, data);
      if (order.status !== "draft") fail("purchase.invalid_transition");
      const supplierChanged = data.supplierId !== undefined && data.supplierId !== order.supplier.id;
      if (
        !supplierChanged &&
        !data.items &&
        (data.notes === undefined || data.notes === order.notes) &&
        (data.expectedOn === undefined || data.expectedOn === order.expectedOn)
      )
        noChanges();
      const seller = supplierChanged ? supplier(data.supplierId!) : order.supplier;
      const lines = data.items ? items(data.items) : order.items;
      const next = C.PurchaseOrderSchema.parse({
        ...order,
        supplier: seller,
        items: lines,
        total: total(lines),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
        ...(data.expectedOn !== undefined ? { expectedOn: data.expectedOn } : {}),
        editorIds:
          session.user.id === order.created.userId
            ? order.editorIds
            : Array.from(new Set([...order.editorIds, session.user.id])),
      });
      Object.assign(order, next);
      touch(order);
      lock(lines);
      return view(order);
    },
    submit: (id, input) => transition(id, "submit", input),
    approve: (id, input) => transition(id, "approve", input),
    reject: (id, input) => transition(id, "reject", input),
    send: (id, input) => transition(id, "send", input),
    cancel: (id, input) => transition(id, "cancel", input),
    close: (id, input) => transition(id, "close", input),
    async approvalLimits() {
      await settings();
      return C.PurchaseApprovalLimitListSchema.parse({
        items: [...db.limits].sort((a, b) => a.roleName.localeCompare(b.roleName) || a.roleId.localeCompare(b.roleId)),
      });
    },
    async updateApprovalLimits(input) {
      await settings();
      const data = parse(C.PurchaseApprovalLimitsUpdateRequestSchema, input);
      for (const [i, l] of data.limits.entries())
        if (!db.limits.some((r) => r.roleId === l.roleId)) fail("validation_failed", `limits.${i}.roleId`);
      db.limits = db.limits.map((l) => {
        const next = data.limits.find((n) => n.roleId === l.roleId);
        return {
          ...l,
          configured: !!next,
          maxTotal: next?.maxTotal == null ? null : C.centsToMoney(C.moneyToCents(next.maxTotal)),
        };
      });
      return C.PurchaseApprovalLimitListSchema.parse({
        items: [...db.limits].sort((a, b) => a.roleName.localeCompare(b.roleName) || a.roleId.localeCompare(b.roleId)),
      });
    },
  };
}
