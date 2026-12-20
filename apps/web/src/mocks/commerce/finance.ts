import * as C from "@sl/contracts";
import { createAdvancesMock } from "./advances";
import type { FinanceData } from "@/features/finance/data";
import { createTitleOperations } from "./titles";
import { createSettlementOperations } from "./settlements";
import { createBankReconciliationMock } from "./bank-reconciliation";
import { createReportOperations } from "./reports";
import {
  atomic,
  authorize,
  balance,
  cents,
  clone,
  fail,
  find,
  getCommerceStore,
  id,
  money,
  now,
  page,
  parse,
  post,
  settings,
  stamp,
  unit,
  version,
} from "./store";

export function createFinanceMock(s: C.SessionContext): FinanceData {
  const db = () => getCommerceStore(s);
  const manage = () => authorize(s, "finance.settings.manage", true);
  const visible = (a: C.FinanceAccount) =>
    s.networkPermissions.includes("finance.read") || (a.unitId === s.activeUnitId && a.kind !== "transit");
  const account = (key: string) => {
    const a = find(db().accounts, key);
    if (!visible(a)) fail("resource.not_found");
    return a;
  };
  const accountView = (a: C.FinanceAccount): C.FinanceAccount => {
    const operating = db().sessions.some(
      (r) => r.operator.userId === s.user.id && r.status !== "closed" && r.unitId === a.unitId,
    );
    return parse(C.FinanceAccountSchema, {
      ...a,
      hasMovements: db().movements.some((m) => m.accountId === a.id),
      balance:
        (a.kind === "bank" && !s.networkPermissions.includes("finance.read")) ||
        (a.kind === "cash_register" &&
          db().sessions.some((r) => r.register.id === a.id && ["open", "recount"].includes(r.status))) ||
        (operating && (a.kind === "cash_register" || a.kind === "safe"))
          ? null
          : money(balance(db(), a.id)),
    });
  };
  const unique = (rows: { id: string; name: string }[], name: string, except?: string) => {
    if (rows.some((r) => r.id !== except && C.normalizeCatalogName(r.name) === C.normalizeCatalogName(name)))
      fail("finance.name_duplicate", "name");
  };
  const safeUnique = (a: C.FinanceAccount) => {
    if (
      a.kind === "safe" &&
      db().accounts.some((r) => r.id !== a.id && r.kind === "safe" && r.unitId === a.unitId && r.status === "active")
    )
      fail("validation_failed", "unitId", "Esta unidade já tem um cofre ativo.");
  };
  const bank = (key: string) => {
    const a = account(key);
    if (a.kind !== "bank" || a.status !== "active")
      fail("validation_failed", "settlementAccountId", "Selecione uma conta bancária ativa.");
    return a;
  };
  const changeAccount = async (key: string, input: C.FinanceVersionRequest, status: C.ActiveStatus) => {
    await manage();
    const v = parse(C.FinanceVersionRequestSchema, input);
    return atomic(db(), () => {
      const a = account(key);
      version(a, v);
      if (a.kind === "transit") fail("resource.not_found");
      if (
        status === "inactive" &&
        (balance(db(), a.id) !== 0n ||
          db().sessions.some((r) => r.register.id === a.id && r.status !== "closed") ||
          db().transfers.some(
            (t) =>
              t.status === "pending_receipt" &&
              (db().sessions.find((r) => r.id === t.sessionId)?.register.id === a.id ||
                (a.kind === "safe" && a.unitId === t.unitId)),
          ))
      )
        fail("finance.account_has_balance");
      if (status === "active") safeUnique(a);
      a.status = status;
      a.version++;
      a.updatedAt = now();
      return accountView(a);
    });
  };
  const changeAcquirer = async (key: string, input: C.FinanceVersionRequest, status: C.ActiveStatus) => {
    await manage();
    const v = parse(C.FinanceVersionRequestSchema, input);
    return atomic(db(), () => {
      const r = find(db().acquirers, key);
      version(r, v);
      r.status = status;
      r.version++;
      return r;
    });
  };
  const category = (key: string) => {
    const r = find(db().categories, key);
    if (r.systemKey) fail("finance.category_system");
    return r;
  };
  const changeCategory = async (key: string, input: C.FinanceVersionRequest, status: C.ActiveStatus) => {
    await manage();
    const v = parse(C.FinanceVersionRequestSchema, input);
    return atomic(db(), () => {
      const r = category(key);
      version(r, v);
      r.status = status;
      r.version++;
      return r;
    });
  };
  return {
    async accounts(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceAccountListQuerySchema, input);

      return {
        items: db()
          .accounts.filter(
            (a) =>
              visible(a) &&
              (!q.unitId || a.unitId === q.unitId) &&
              (!q.legalEntityId || a.legalEntityId === q.legalEntityId) &&
              (!q.kind || a.kind === q.kind) &&
              (!q.status || a.status === q.status),
          )
          .map(accountView),
      };
    },
    async account(key) {
      await authorize(s, "finance.read");
      return accountView(account(key));
    },
    async createAccount(input) {
      await manage();
      const v = parse(C.FinanceAccountCreateRequestSchema, input);
      return atomic(db(), () => {
        const u = v.unitId ? unit(s, v.unitId, "finance.settings.manage") : null;
        const entity = v.kind === "bank" ? s.units.find((u) => u.legalEntityId === v.legalEntityId) : u;
        if (!entity) fail("validation_failed", "legalEntityId", "Selecione um CNPJ da rede.");
        if (u && entity.legalEntityId !== u.legalEntityId) fail("finance.entity_mismatch", "unitId");
        unique(
          db().accounts.filter((a) => a.legalEntityId === entity.legalEntityId),
          v.name,
        );
        const a: C.FinanceAccount = {
          ...v,
          id: id(),
          legalEntityId: entity.legalEntityId,
          legalEntityName: entity.legalEntityName,
          unitId: u?.id ?? null,
          unitName: u?.name ?? null,
          status: "active",
          balance: "0.00",
          hasMovements: false,
          version: 1,
          createdAt: now(),
          updatedAt: now(),
        };
        safeUnique(a);
        db().accounts.push(a);
        return accountView(a);
      });
    },
    async updateAccount(key, input) {
      await manage();
      const v = parse(C.FinanceAccountUpdateRequestSchema, input);
      return atomic(db(), () => {
        const a = account(key);
        if (a.kind === "transit") fail("resource.not_found");
        version(a, v);
        unique(
          db().accounts.filter((r) => r.legalEntityId === a.legalEntityId),
          v.name,
          key,
        );
        for (const field of ["bankCode", "branch", "accountNumber"] as const)
          if ((a.kind === "bank" && !v[field]) || (a.kind !== "bank" && v[field]))
            fail(
              "validation_failed",
              field,
              a.kind === "bank" ? "Campo obrigatório para conta bancária." : "Só conta bancária tem dados do banco.",
            );
        Object.assign(a, v, { version: a.version + 1, updatedAt: now() });
        return accountView(a);
      });
    },
    deactivateAccount: (key, v) => changeAccount(key, v, "inactive"),
    reactivateAccount: (key, v) => changeAccount(key, v, "active"),
    async openings(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceOpeningListQuerySchema, input);

      return page(
        db().openings.filter((r) => {
          const a = find(db().accounts, r.account.id);
          return visible(a) && (!q.unitId || a.unitId === q.unitId) && (!q.status || r.status === q.status);
        }),
        q,
      );
    },
    async requestOpening(input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceOpeningCreateRequestSchema, input);
      return atomic(db(), () => {
        const a = account(v.accountId);
        if (a.unitId) unit(s, a.unitId, "finance.write", false);
        else if (!s.networkPermissions.includes("finance.write")) fail("access.forbidden");
        if (a.kind === "transit") fail("validation_failed", "accountId", "A conta de trânsito não tem saldo inicial.");
        if (a.status !== "active") fail("finance.account_inactive");
        if (
          db().movements.some((m) => m.accountId === a.id) ||
          db().openings.some((o) => o.account.id === a.id && o.status !== "rejected")
        )
          fail("finance.opening_closed", "accountId");
        const r: C.FinanceOpening = {
          id: id(),
          account: { id: a.id, name: a.name, kind: a.kind, unitName: a.unitName },
          amount: money(cents(v.amount)),
          note: v.note,
          status: "pending",
          requested: stamp(s),
          decided: null,
          rejected: null,
        };
        db().openings.push(r);
        return r;
      });
    },
    async approveOpening(key) {
      await authorize(s, "finance.approve", true);
      return atomic(db(), () => {
        const r = find(db().openings, key);
        account(r.account.id);
        if (r.status !== "pending") fail("finance.invalid_transition");
        if (r.requested.userId === s.user.id) fail("finance.self_approval");
        r.status = "approved";
        r.decided = stamp(s);
        post(db(), "opening", r.id);
        return r;
      });
    },
    async rejectOpening(key, input) {
      await authorize(s, "finance.approve", true);
      const v = parse(C.FinanceRejectRequestSchema, input);
      return atomic(db(), () => {
        const r = find(db().openings, key);
        account(r.account.id);
        if (r.status !== "pending") fail("finance.invalid_transition");
        if (r.requested.userId === s.user.id) fail("finance.self_approval");
        r.status = "rejected";
        r.decided = stamp(s);
        r.rejected = { ...stamp(s), reason: v.reason };
        return r;
      });
    },
    async unitSettings(key) {
      await authorize(s, "finance.read");
      unit(s, key, "finance.read", false);
      return clone(settings(db(), s, key));
    },
    async updateUnitSettings(key, input) {
      await manage();
      const v = parse(C.FinanceUnitSettingsUpdateRequestSchema, input);
      const u = unit(s, key, "finance.settings.manage", false);
      return atomic(db(), () => {
        const r = settings(db(), s, key);
        version(r, v);
        if (!s.networkPermissions.includes("admin.settings.manage")) {
          if (cents(v.cashTolerance) > 1000n)
            fail(
              "validation_failed",
              "cashTolerance",
              "Acima de R$ 10,00, só o Administrador da rede altera a tolerância",
            );
          if (cents(v.cashExpenseLimit) > 100000n)
            fail(
              "validation_failed",
              "cashExpenseLimit",
              "Acima de R$ 1.000,00, só o Administrador da rede altera o limite",
            );
        }
        let receivingAccount = null;
        if (v.receivingAccountId) {
          const a = bank(v.receivingAccountId);
          if (a.legalEntityId !== u.legalEntityId) fail("finance.entity_mismatch", "receivingAccountId");
          receivingAccount = { id: a.id, name: a.name };
        }
        const updated = {
          ...r,
          receivingAccount,
          cashTolerance: money(cents(v.cashTolerance)),
          cashExpenseLimit: money(cents(v.cashExpenseLimit)),
          version: r.version + 1,
        };
        db().settings = db().settings.filter((r) => r.unitId !== key);
        db().settings.push(updated);
        return updated;
      });
    },
    async acquirers() {
      await authorize(s, "finance.read");
      return clone({ items: db().acquirers });
    },
    async createAcquirer(input) {
      await manage();
      const v = parse(C.CardAcquirerCreateRequestSchema, input);
      return atomic(db(), () => {
        unique(db().acquirers, v.name);
        const a = bank(v.settlementAccountId);
        const r: C.CardAcquirer = {
          id: id(),
          name: v.name,
          settlementAccount: { id: a.id, name: a.name, legalEntityName: a.legalEntityName },
          status: "active",
          feeRules: [],
          version: 1,
        };
        db().acquirers.push(r);
        return r;
      });
    },
    async updateAcquirer(key, input) {
      await manage();
      const v = parse(C.CardAcquirerUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = find(db().acquirers, key);
        version(r, v);
        unique(db().acquirers, v.name, key);
        const a = bank(v.settlementAccountId);
        r.name = v.name;
        r.settlementAccount = { id: a.id, name: a.name, legalEntityName: a.legalEntityName };
        r.version++;
        return r;
      });
    },
    deactivateAcquirer: (key, v) => changeAcquirer(key, v, "inactive"),
    reactivateAcquirer: (key, v) => changeAcquirer(key, v, "active"),
    async createFeeRule(key, input) {
      await manage();
      const v = parse(C.CardFeeRuleCreateRequestSchema, input);
      return atomic(db(), () => {
        const r = find(db().acquirers, key),
          capturedNow = now(),
          validFrom = v.validFrom ?? capturedNow;
        if (validFrom < capturedNow)
          fail("validation_failed", "validFrom", "A vigência começa agora ou depois, nunca retroativa.");
        if (
          r.feeRules.some(
            (f) =>
              f.mode === v.mode &&
              f.validFrom === validFrom &&
              f.installmentsFrom <= v.installmentsTo &&
              v.installmentsFrom <= f.installmentsTo,
          )
        )
          fail(
            "validation_failed",
            "installmentsFrom",
            "Já há uma regra deste modo para estas parcelas com a mesma vigência.",
          );
        r.feeRules.push({
          ...v,
          id: id(),
          validFrom,
          feePercent: C.basisPointsToPercent(C.percentToBasisPoints(v.feePercent)),
          created: stamp(s),
        });
        r.version++;
        return r;
      });
    },
    async categories(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceCategoryListQuerySchema, input);
      return clone({
        items: db().categories.filter(
          (c) => (!q.direction || c.direction === q.direction) && (!q.status || c.status === q.status),
        ),
      });
    },
    async createCategory(input) {
      await manage();
      const v = parse(C.FinanceCategoryCreateRequestSchema, input);
      return atomic(db(), () => {
        unique(
          db().categories.filter((c) => c.direction === v.direction),
          v.name,
        );
        const parent = v.parentId ? find(db().categories, v.parentId) : null;
        if (parent && (parent.parentId || parent.direction !== v.direction || parent.status !== "active"))
          fail("validation_failed", "parentId", "A categoria-mãe é ativa, de primeiro nível e do mesmo tipo.");
        const r: C.FinanceCategory = {
          ...v,
          id: id(),
          parentName: parent?.name ?? null,
          systemKey: null,
          status: "active",
          version: 1,
        };
        db().categories.push(r);
        return r;
      });
    },
    async updateCategory(key, input) {
      await manage();
      const v = parse(C.FinanceCategoryUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = category(key);
        version(r, v);
        unique(
          db().categories.filter((c) => c.direction === r.direction),
          v.name,
          key,
        );
        r.name = v.name;
        r.version++;
        db()
          .categories.filter((c) => c.parentId === key)
          .forEach((c) => {
            c.parentName = v.name;
          });
        return r;
      });
    },
    deactivateCategory: (key, v) => changeCategory(key, v, "inactive"),
    reactivateCategory: (key, v) => changeCategory(key, v, "active"),

    ...createTitleOperations(s),
    ...createSettlementOperations(s),
    ...createReportOperations(s),
    ...createAdvancesMock(s),
    ...createBankReconciliationMock(s),
    async alerts(input) {
      const result = await createReportOperations(s).alerts(input);
      const q = parse(C.FinanceAlertQuerySchema, input);
      const visible = (unitId: string) =>
        (!q.unitId || unitId === q.unitId) &&
        (s.networkPermissions.includes("finance.approve") ||
          (s.permissions.includes("finance.approve") && unitId === s.activeUnitId));
      for (const t of db().titles.filter(
        (t) => visible(t.unitId) && t.meta?.flags.includes("paid_upfront") && !t.meta.postReviewed,
      )) {
        result.items.push({
          kind: "paid_upfront_to_review",
          message: "Despesa já paga aguardando conferência posterior.",
          unitId: t.unitId,
          refId: t.id,
          createdAt: t.meta!.createdAt,
        });
      }
      for (const r of db().recurring.filter((r) => visible(r.unitId) && r.status === "pending_approval")) {
        result.items.push({
          kind: "recurring_to_approve",
          message: "Despesa fixa aguardando aprovação.",
          unitId: r.unitId,
          refId: r.id,
          createdAt: r.created.at,
        });
      }
      return parse(C.FinanceAlertListSchema, result);
    },
  };
}
