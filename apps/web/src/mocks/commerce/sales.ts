import { checkPackageDraft, refreshPackageDates } from "./packages";
import { cancelSentTerms, draftParties, freshParties } from "@/mocks/packages/terms";
import { applicationsStore } from "@/mocks/applications/store";
import { assertInvoiceReduction, reduceInvoice } from "./invoice";
import { getPatientStore } from "@/mocks/patients/store";
import * as C from "@sl/contracts";
import type { SalesData } from "@/features/sales/data";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { catalogState } from "@/mocks/supplies/catalog-workspace";
import {
  atomic,
  authorize,
  cents,
  clone,
  currentPrice,
  discountLimit,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  itemName,
  matches,
  money,
  now,
  ownSession,
  page,
  parse,
  person,
  post,
  recalc,
  saleView,
  settings,
  stamp,
  sum,
  unit,
  version,
  type StoredSale,
} from "./store";
import {
  addEntitlements,
  applyCancellation,
  cancellation,
  confirmSale,
  contractPricing,
  exceedsLimit,
  nextReceipt,
  priceItems,
  requestBase,
  settlementDate,
  unitAgreements,
  validateRefundPlan,
} from "./sale-rules";

/** O convênio como a venda o guarda, com quem conferiu o direito da pessoa. */
const agreementOf = (
  s: C.SessionContext,
  { contract }: NonNullable<ReturnType<typeof contractPricing>>,
): NonNullable<C.Sale["agreement"]> => ({
  contractId: contract.id,
  contractNumber: contract.number,
  companyName: contract.company.tradeName ?? contract.company.corporateName,
  confirmed: stamp(s),
});

export function createSalesMock(s: C.SessionContext): SalesData {
  const db = () => getCommerceStore(s);
  const get = (key: string, permission: C.PermissionCode = "sales.read") => {
    const r = find(db().sales, key);
    unit(s, r.unitId, permission, false);
    if (
      r.company &&
      permission === "sales.write" &&
      !s.networkPermissions.includes("companies.read") &&
      (r.unitId !== s.activeUnitId || !s.permissions.includes("companies.read"))
    )
      fail("access.forbidden");
    recalc(db(), r);
    return r;
  };
  const pending = (r: StoredSale) => {
    if (r.requests.some((q) => q.status === "pending")) fail("sale.request_pending");
  };
  const confirmed = (r: StoredSale) => {
    if (r.status !== "confirmed") fail("sale.invalid_transition");
  };
  const request = (key: string) => {
    const sale = db().sales.find((r) => r.requests.some((q) => q.id === key)) ?? fail("resource.not_found");
    get(sale.id);
    return { sale, r: find(sale.requests, key) };
  };
  const refund = (key: string) => {
    const sale = db().sales.find((r) => r.refunds.some((q) => q.id === key)) ?? fail("resource.not_found");
    get(sale.id);
    return { sale, r: find(sale.refunds, key) };
  };
  const other = (sale: StoredSale, r: C.SaleRequest) => {
    if (r.requested.userId === s.user.id || sale.authorIds.includes(s.user.id)) fail("sale.self_approval");
  };
  const touch = (sale: StoredSale) => {
    sale.version++;
    recalc(db(), sale);
    return saleView(db(), sale);
  };
  const mutateService = async (key: string, input: C.SaleVersionRequest, status: C.ActiveStatus) => {
    await authorize(s, "sales.prices.manage", true);
    const v = parse(C.SaleVersionRequestSchema, input);
    return atomic(db(), () => {
      const r = find(db().services, key);
      version(r, v);
      r.status = status;
      r.version++;
      r.updatedAt = now();
      return r;
    });
  };
  const uniqueService = (name: string, key?: string) => {
    if (db().services.some((r) => r.id !== key && C.normalizeCatalogName(r.name) === C.normalizeCatalogName(name)))
      fail("finance.name_duplicate", "name");
  };
  const receipt = (sale: StoredSale, p: C.SalePayment | C.SaleRefund, kind: "payment" | "refund"): C.SaleReceipt => {
    const u = s.units.find((u) => u.id === sale.unitId)!;
    const copy = db().printed.includes(p.id);
    if (!copy) db().printed.push(p.id);
    return parse(C.SaleReceiptSchema, {
      kind,
      number: p.receiptNumber,
      copy,
      unit: { name: u.name, legalEntityName: u.legalEntityName, cnpj: u.legalEntityCnpj },
      saleNumber: sale.number,
      payerName: sale.payer!.name,
      items: (kind === "refund"
        ? (sale.requests.find((r) => r.id === (p as StoredSale["refunds"][number]).requestId)?.items ?? []).map(
            (i) => ({
              item: find(sale.items, i.itemId),
              quantity: i.quantity,
              total: i.amount,
            }),
          )
        : sale.items
            .filter((i) => i.quantity > i.cancelledQuantity)
            .map((item) => ({
              item,
              quantity: item.quantity - item.cancelledQuantity,
              total: item.total,
            }))
      ).map(({ item, quantity, total }) => {
        const beneficiary = item.beneficiary?.personId;
        const visible =
          beneficiary === sale.payer?.personId ||
          getPatientStore(s.tenant.id).links.some(
            (link) =>
              link.patientId === beneficiary && link.guardianId === sale.payer?.personId && link.endedAt === null,
          );
        const hidden = item.itemKind === "vaccine" && !visible;
        return {
          itemName: hidden ? "Vacina" : item.itemName,
          beneficiaryName: hidden ? null : (item.beneficiary?.name ?? null),
          quantity,
          total,
        };
      }),
      method:
        kind === "payment"
          ? C.PAYMENT_METHOD_LABELS[(p as C.SalePayment).method]
          : C.REFUND_METHOD_LABELS[(p as C.SaleRefund).method],
      amount: p.amount,
      change: "change" in p ? p.change : null,
      installments: "installments" in p ? p.installments : null,
      saleTotal: sale.total,
      openBalance: sale.openBalance,
      issuedAt: "received" in p ? p.received.at : (p.executed ?? p.created).at,
      operatorName: ("received" in p ? p.received.name : (p.executed ?? p.created).name) ?? "",
      notice: C.RECEIPT_NOTICE,
    });
  };
  return {
    async services(input) {
      await authorize(s, s.networkPermissions.includes("companies.manage") ? "companies.manage" : "sales.read");
      const q = parse(C.SaleServiceListQuerySchema, input);
      return page(
        db().services.filter((r) => (!q.status || r.status === q.status) && matches(q.q, r.name)),
        q,
      );
    },
    async service(key) {
      await authorize(s, "sales.read");
      return clone(find(db().services, key));
    },
    async createService(input) {
      await authorize(s, "sales.prices.manage", true);
      const v = parse(C.SaleServiceCreateRequestSchema, input);
      return atomic(db(), () => {
        uniqueService(v.name);
        const r = { ...v, id: id(), status: "active" as const, version: 1, createdAt: now(), updatedAt: now() };
        db().services.push(r);
        return r;
      });
    },
    async updateService(key, input) {
      await authorize(s, "sales.prices.manage", true);
      const v = parse(C.SaleServiceUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = find(db().services, key);
        version(r, v);
        uniqueService(v.name, key);
        Object.assign(r, v, { version: r.version + 1, updatedAt: now() });
        return r;
      });
    },
    deactivateService: (key, v) => mutateService(key, v, "inactive"),
    reactivateService: (key, v) => mutateService(key, v, "active"),
    async agreements(input) {
      await authorize(s, "sales.write");
      const q = parse(C.SaleAgreementQuerySchema, input);
      unit(s, q.unitId, "sales.write");
      return parse(C.SaleAgreementListSchema, unitAgreements(db(), s, q.unitId));
    },
    async currentPrices(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SaleCurrentPriceQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      const items = [
        ...db()
          .packages.filter((p) => p.status === "active")
          .map((p) => ({ kind: "package" as const, id: p.id })),
        ...getSuppliesStore(s)
          .vaccines.filter((v) => v.status === "active")
          .map((v) => ({ kind: "vaccine" as const, id: v.id })),
        ...db()
          .services.filter((v) => v.status === "active")
          .map((v) => ({ kind: "service" as const, id: v.id })),
      ];
      return {
        items: items
          .filter((i) =>
            db().prices.some(
              (p) =>
                p.itemId === i.id &&
                p.itemKind === i.kind &&
                (!p.unitId || p.unitId === q.unitId) &&
                !p.cancelled &&
                p.validFrom <= now(),
            ),
          )
          .map((i) => currentPrice(db(), s, q.unitId, i.kind, i.id)),
        discountLimitPercent: discountLimit(db(), s, q.unitId),
      };
    },
    // (0.83.0, ADR-0062) A tabela da tela de preços, com a regra da API: o vigente como `currentPrices` e a próxima
    // troca pela mesma escolha no instante em que o agendado começa (o da unidade antes do da rede; o cancelado não conta).
    async priceTable(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SalePriceTableQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      const evaluatedAt = now();
      const supplies = getSuppliesStore(s);
      const aliases = catalogState(s).aliases;
      const rowsOf = (kind: C.SaleItemKind, itemId: string) =>
        db()
          .prices.filter(
            (p) => !p.cancelled && p.itemKind === kind && p.itemId === itemId && (!p.unitId || p.unitId === q.unitId),
          )
          .sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom));
      const pickAt = (rows: C.SalePriceEntry[], instant: number) => {
        const live = rows.filter((p) => Date.parse(p.validFrom) <= instant);
        const local = live.find((p) => p.unitId === q.unitId);
        const network = live.find((p) => p.unitId === null);
        const chosen = local ?? network;
        return chosen
          ? {
              price: chosen.price,
              source: local ? ("unit" as const) : ("network" as const),
              validFrom: new Date(chosen.validFrom).toISOString(),
              unitPriceOlderThanNetwork:
                !!local && !!network && Date.parse(local.validFrom) < Date.parse(network.validFrom),
            }
          : null;
      };
      const items = [
        ...supplies.vaccines
          .filter((v) => v.status === "active")
          .map((v) => ({
            kind: "vaccine" as const,
            id: v.id,
            name: v.name,
            catalog: {
              abbreviation: v.abbreviation,
              aliases: (aliases[v.id] ?? []).map((a) => a.alias),
              cardGroup: v.cardGroup,
              sipniCode: v.sipniCode,
              products: supplies.products
                .filter((p) => p.vaccineId === v.id && p.status === "active")
                .sort((a, b) => a.tradeName.localeCompare(b.tradeName, "pt-BR"))
                .map((p) => ({
                  tradeName: p.tradeName,
                  manufacturer: p.manufacturer,
                  gtin: p.gtin,
                  anvisaRegistration: p.anvisaRegistration,
                  sipniCode: p.sipniCode,
                })),
            },
          })),
        ...db()
          .services.filter((v) => v.status === "active")
          .map((v) => ({ kind: "service" as const, id: v.id, name: v.name, catalog: null })),
        ...db()
          .packages.filter((p) => p.status === "active")
          .map((p) => ({ kind: "package" as const, id: p.id, name: p.name, catalog: null })),
      ];
      const at = Date.parse(evaluatedAt);
      return parse(C.SalePriceTableSchema, {
        unitId: q.unitId,
        evaluatedAt,
        items: items
          .flatMap((item) => {
            const rows = rowsOf(item.kind, item.id);
            const current = pickAt(rows, at);
            const instants = [...new Set(rows.map((p) => Date.parse(p.validFrom)).filter((t) => t > at))].sort(
              (a, b) => a - b,
            );
            let scheduled: { price: string; source: "unit" | "network"; validFrom: string } | null = null;
            for (const instant of instants) {
              const next = pickAt(rows, instant);
              // Só o que muda o valor ou a origem, como na API: um agendado igual ao de hoje não esconde a troca seguinte.
              if (next && (next.price !== current?.price || next.source !== current.source)) {
                scheduled = { price: next.price, source: next.source, validFrom: next.validFrom };
                break;
              }
            }
            if (!current && !scheduled) return [];
            return [
              { itemKind: item.kind, itemId: item.id, itemName: item.name, current, scheduled, catalog: item.catalog },
            ];
          })
          .sort((a, b) => a.itemName.localeCompare(b.itemName, "pt-BR")),
      });
    },
    async priceHistory(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SalePriceHistoryQuerySchema, input);
      if (q.unitId) unit(s, q.unitId, "sales.read");
      return page(
        db()
          .prices.filter(
            (p) =>
              p.itemId === q.itemId &&
              p.itemKind === q.itemKind &&
              (!p.unitId || p.unitId === (q.unitId ?? s.activeUnitId)),
          )
          .sort((a, b) => b.validFrom.localeCompare(a.validFrom)),
        q,
      );
    },
    async createPrice(input) {
      await authorize(s, "sales.prices.manage", true);
      const v = parse(C.SalePriceCreateRequestSchema, input);
      return atomic(db(), () => {
        const u = v.unitId ? unit(s, v.unitId, "sales.prices.manage") : null;
        itemName(db(), s, v.itemKind, v.itemId);
        const capturedNow = now();
        const validFrom = v.validFrom ?? capturedNow;
        if (validFrom < capturedNow)
          fail("validation_failed", "validFrom", "A vigência começa agora ou depois, nunca retroativa.");
        if (
          db().prices.some(
            (p) =>
              !p.cancelled &&
              p.itemId === v.itemId &&
              p.itemKind === v.itemKind &&
              p.unitId === v.unitId &&
              p.validFrom === validFrom,
          )
        )
          fail("validation_failed", "validFrom", "Já há um preço com esta vigência.");
        const p = {
          ...v,
          id: id(),
          unitName: u?.name ?? null,
          price: money(cents(v.price)),
          validFrom,
          created: stamp(s),
          cancelled: null,
        };
        db().prices.push(p);
        return p;
      });
    },
    async cancelPrice(key) {
      await authorize(s, "sales.prices.manage", true);
      return atomic(db(), () => {
        const price = find(db().prices, key);
        if (price.cancelled) return price;
        if (price.validFrom <= now()) fail("sale.price_in_effect");
        price.cancelled = stamp(s);
        return price;
      });
    },
    async discountLimits() {
      await authorize(s, "admin.settings.manage", true);
      return clone({ items: db().limits });
    },
    async updateDiscountLimits(input) {
      await authorize(s, "admin.settings.manage", true);
      const v = parse(C.SaleDiscountLimitsUpdateRequestSchema, input);
      return atomic(db(), () => {
        v.limits.forEach((l) => {
          if (!db().limits.some((r) => r.roleId === l.roleId))
            fail("validation_failed", "limits", "Papel não encontrado.");
        });
        db().limits.forEach((r) => {
          const l = v.limits.find((l) => l.roleId === r.roleId);
          r.configured = !!l;
          r.maxPercent = l ? C.basisPointsToPercent(C.percentToBasisPoints(l.maxPercent)) : null;
        });
        return { items: db().limits };
      });
    },
    async list(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SaleListQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      const rows = db()
        .sales.filter(
          (r) =>
            r.unitId === q.unitId &&
            (!q.companyId || r.company?.companyId === q.companyId) &&
            (!q.status || r.status === q.status) &&
            (!q.paymentStatus || r.paymentStatus === q.paymentStatus) &&
            (!q.from || day(s, r.unitId, r.created.at) >= q.from) &&
            (!q.to || day(s, r.unitId, r.created.at) <= q.to) &&
            (!q.operatorId || r.created.userId === q.operatorId) &&
            (!q.personId ||
              r.payer?.personId === q.personId ||
              r.items.some((i) => i.beneficiary?.personId === q.personId)) &&
            (!q.unpaidOver24h ||
              (r.customerKind === "person" &&
                r.status === "confirmed" &&
                r.paidTotal === "0.00" &&
                r.confirmed &&
                Date.parse(now()) - Date.parse(r.confirmed.at) > 86400000)),
        )
        .sort((a, b) => b.created.at.localeCompare(a.created.at));
      return page(
        rows.map((r) => ({
          id: r.id,
          unitId: r.unitId,
          number: r.number,
          status: r.status,
          paymentStatus: r.paymentStatus,
          customerKind: r.customerKind,
          payerName: r.payer ? person(s, r.payer.personId, false, false).name : (r.company?.corporateName ?? null),
          companyName: r.company?.corporateName ?? null,
          itemsLabel: r.items.map((i) => `${i.itemName} × ${i.quantity - i.cancelledQuantity}`).join(", "),
          total: r.total,
          openBalance: r.openBalance,
          createdAt: r.created.at,
          createdByName: r.created.name,
          confirmedAt: r.confirmed?.at ?? null,
        })),
        q,
      );
    },
    async get(key) {
      await authorize(s, "sales.read");
      const r = get(key);
      const result = saleView(db(), r);
      if (result.payer) result.payer = person(s, result.payer.personId, false, false);
      result.items = result.items.map((i) => ({
        ...freshParties(s, i),
        beneficiary: i.beneficiary ? person(s, i.beneficiary.personId, false, false) : null,
      }));
      return result;
    },
    async create(input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleCreateRequestSchema, input);
      const u = unit(s, v.unitId, "sales.write");
      return atomic(db(), () => {
        const pricing = contractPricing(db(), s, u.id, {
          company: v.customerKind === "company" ? { contractId: v.contractId! } : null,
          agreement: v.agreement,
        });
        const contract = pricing?.payer === "company" ? pricing.contract : null;
        const payer = contract ? null : person(s, v.payerPersonId!, false, true, false),
          items = priceItems(db(), s, u.id, v.items, v.saleDiscount, pricing);
        draftParties(db(), s, u.id, [], v.items, items);
        const sale: StoredSale = {
          id: id(),
          unitId: u.id,
          unitName: u.name,
          legalEntityId: u.legalEntityId,
          number: null,
          customerKind: v.customerKind,
          payer,
          company: contract
            ? {
                companyId: contract.company.id,
                cnpj: contract.company.cnpj,
                corporateName: contract.company.corporateName,
                tradeName: contract.company.tradeName,
                contractId: contract.id,
                contractNumber: contract.number,
              }
            : null,
          ...(pricing?.payer === "beneficiary" && { agreement: agreementOf(s, pricing) }),
          billing: contract ? "invoice" : "counter",
          invoice: [],
          status: "draft",
          paymentStatus: "unpaid",
          grossTotal: "0.00",
          discountTotal: "0.00",
          total: "0.00",
          paidTotal: "0.00",
          refundedTotal: "0.00",
          refundPendingTotal: "0.00",
          openBalance: "0.00",
          saleDiscount: v.saleDiscount ? { ...v.saleDiscount, value: money(cents(v.saleDiscount.value)) } : null,
          items,
          payments: [],
          refunds: [],
          requests: [],
          entitlements: { pending: 0, cancelled: 0, other: 0 },
          notes: v.notes,
          created: stamp(s),
          confirmed: null,
          cancelled: null,
          version: 1,
          authorIds: [s.user.id],
          draftInput: v,
        };
        db().sales.push(sale);
        return saleView(db(), sale);
      });
    },
    async update(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        version(r, v);
        if (r.status !== "draft") fail("sale.invalid_transition");
        if (r.customerKind === "person" && !v.payerPersonId)
          fail("validation_failed", "payerPersonId", "Selecione o pagador");
        r.payer = r.customerKind === "person" ? person(s, v.payerPersonId!, false, true, false) : null;
        const previous = r.items;
        // Sem o campo, o rascunho continua com o convênio que tem; nulo tira.
        const agreement = v.agreement === undefined ? r.agreement : v.agreement;
        const pricing = contractPricing(db(), s, r.unitId, { company: r.company, agreement });
        if (v.agreement) r.agreement = agreementOf(s, pricing!);
        if (v.agreement === null) delete r.agreement;
        r.items = priceItems(db(), s, r.unitId, v.items, v.saleDiscount, pricing);
        draftParties(db(), s, r.unitId, previous, v.items, r.items);
        r.saleDiscount = v.saleDiscount ? { ...v.saleDiscount, value: money(cents(v.saleDiscount.value)) } : null;
        r.notes = v.notes;
        r.draftInput = {
          ...v,
          unitId: r.unitId,
          customerKind: r.customerKind,
          contractId: r.company?.contractId ?? null,
        };
        if (!r.authorIds.includes(s.user.id)) r.authorIds.push(s.user.id);
        return touch(r);
      });
    },
    async confirm(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleVersionRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        version(r, v);
        if (r.status !== "draft") fail("sale.invalid_transition");
        if (r.payer) person(s, r.payer.personId);
        const pricing = contractPricing(db(), s, r.unitId, r);
        for (const i of r.items) {
          checkPackageDraft(db(), s, r, i);
          if (
            (pricing?.find(i) || pricing?.payer === "company"
              ? pricing.find(i)?.price
              : currentPrice(db(), s, r.unitId, i.itemKind, i.itemId).price) !== i.listPrice
          )
            fail(
              "sale.price_changed",
              "items",
              `${i.itemName}: o preço vigente mudou. Recarregue os preços, salve o rascunho e confirme novamente.`,
            );
          if (i.beneficiary) person(s, i.beneficiary.personId, true);
        }
        if (exceedsLimit(db(), s, r) || cents(r.total) === 0n) {
          r.status = "awaiting_approval";
          r.version++;
          const req = requestBase(s, r, "discount");
          req.reason = "Desconto acima da alçada ou cortesia";
          r.requests.push(req);
        } else confirmSale(db(), s, r);
        return saleView(db(), r);
      });
    },
    async discard(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleVersionRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        version(r, v);
        if (r.status !== "draft") fail("sale.invalid_transition");
        r.status = "discarded";
        return touch(r);
      });
    },
    async cancel(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleCancelRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        version(r, v);
        confirmed(r);
        if (
          r.requests.some((q) => q.status === "pending") ||
          r.payments.some((p) => !p.corrected) ||
          cents(r.paidTotal) > 0n
        )
          fail("sale.invalid_transition");
        if (db().entitlements.some((e) => e.saleId === r.id && e.status !== "pending"))
          fail("sale.entitlement_not_cancellable");
        const rows = cancellation(
          db(),
          r,
          r.items
            .filter((i) => i.quantity > i.cancelledQuantity)
            .map((i) => {
              // No pacote, o cancelamento é por dose, como na API.
              const doses = db().entitlements.filter((e) => i.package && e.saleItemId === i.id);
              return {
                itemId: i.id,
                quantity: doses.length || i.quantity - i.cancelledQuantity,
                ...(i.package && { entitlementIds: doses.map((e) => e.id) }),
              };
            }),
        );
        if (r.company) reduceInvoice(db(), s, r, 0n, `Venda cancelada: ${v.reason}`);
        applyCancellation(db(), r, rows);
        cancelSentTerms(db(), s, r);
        r.status = "cancelled";
        r.cancelled = { ...stamp(s), reason: v.reason };
        return touch(r);
      });
    },
    async pay(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SalePaymentCreateRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        if (r.unitId !== s.activeUnitId) fail("sale.unit_mismatch");
        confirmed(r);
        if (r.billing === "invoice")
          fail("sale.invalid_transition", undefined, "Venda à empresa é recebida pela baixa da fatura.");
        const cash = ownSession(db(), s, r.unitId);
        if (cents(v.amount) > cents(r.openBalance)) fail("sale.payment_exceeds_balance", "amount");
        const all = db()
          .sales.flatMap((r) => r.payments)
          .filter((p) => !p.corrected);
        if (v.method === "pix" && all.some((p) => p.pixE2eId === v.pixE2eId))
          fail("sale.duplicate_payment_reference", "pixE2eId");
        if (
          "nsu" in v &&
          all.some(
            (p) =>
              p.nsu === v.nsu && p.acquirerId === v.acquirerId && day(s, p.unitId, p.received.at) === day(s, r.unitId),
          )
        )
          fail("sale.duplicate_payment_reference", "nsu");
        const p: StoredSale["payments"][number] = {
          acquirerId: "acquirerId" in v ? v.acquirerId : undefined,
          id: id(),
          method: v.method,
          amount: money(cents(v.amount)),
          tendered: v.method === "cash" ? money(cents(v.tendered)) : null,
          change: v.method === "cash" ? money(cents(v.tendered) - cents(v.amount)) : null,
          acquirerName: null,
          cardBrand: "cardBrand" in v ? v.cardBrand : null,
          cardMode: v.method === "debit_card" ? "debit" : v.method === "credit_card" ? v.cardMode : null,
          installments: v.method === "credit_card" ? v.installments : v.method === "debit_card" ? 1 : null,
          nsu: "nsu" in v ? v.nsu : null,
          pixE2eId: v.method === "pix" ? v.pixE2eId : null,
          bankReference: v.method === "bank_transfer" ? v.bankReference : null,
          receiptNumber: nextReceipt(db(), r.unitId),
          unitId: r.unitId,
          sessionId: cash.id,
          received: stamp(s),
          bankConfirmation: v.method === "cash" ? "not_applicable" : "pending",
          corrected: null,
        };
        if ("acquirerId" in v) {
          const a = find(db().acquirers, v.acquirerId);
          if (a.status !== "active") fail("validation_failed", "acquirerId", "Escolha uma maquininha ativa.");
          const bank = find(db().accounts, a.settlementAccount.id);
          if (bank.status !== "active" || bank.legalEntityId !== r.legalEntityId)
            fail("finance.entity_mismatch", "acquirerId");
          p.acquirerName = a.name;
          const n = p.cardMode === "installment_merchant" ? p.installments! : 1;
          if (cents(p.amount) < BigInt(n))
            fail("validation_failed", "installments", "Cada parcela deve ter ao menos R$ 0,01.");
          const rule = a.feeRules
            .filter(
              (f) => f.mode === p.cardMode && f.installmentsFrom <= n && f.installmentsTo >= n && f.validFrom <= now(),
            )
            .sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
          if (!rule)
            fail(
              "validation_failed",
              v.method === "debit_card" ? "acquirerId" : "installments",
              "A maquininha não tem taxa vigente para este modo e número de parcelas.",
            );
          C.splitInstallments(cents(p.amount), n).forEach((gross, i) => {
            const fee = C.percentOfCents(gross, rule.feePercent);
            db().titles.push({
              id: id(),
              paymentId: p.id,
              refundId: null,
              accountId: bank.id,
              unitId: r.unitId,
              origin: "card",
              direction: "receivable",
              installment: i + 1,
              gross: money(gross),
              fee: money(fee),
              net: money(gross - fee),
              remaining: money(gross - fee),
              status: "open",
              dueOn: settlementDate(day(s, r.unitId), rule.firstSettlementDays + i * rule.intervalDays),
              feeRule: clone(rule),
            });
          });
        } else if (v.method !== "cash") {
          const account = settings(db(), s, r.unitId).receivingAccount;
          if (!account)
            fail("validation_failed", "method", "Configure a conta de recebimento do PIX e das transferências.");
          if (find(db().accounts, account.id).status !== "active") fail("finance.account_inactive");
          db().titles.push({
            id: id(),
            paymentId: p.id,
            refundId: null,
            accountId: account.id,
            unitId: r.unitId,
            origin: v.method === "pix" ? "counter_pix" : "counter_transfer",
            direction: "receivable",
            installment: 1,
            gross: p.amount,
            fee: "0.00",
            net: p.amount,
            remaining: p.amount,
            status: "open",
            dueOn: day(s, r.unitId),
            feeRule: null,
          });
        }
        r.payments.push(p);
        if (v.method === "cash") post(db(), "payment", p.id);
        return touch(r);
      });
    },
    async exchange(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleExchangeRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key, "sales.write");
        if (r.company)
          fail("sale.invalid_transition", undefined, "Para trocar itens da empresa, cancele e crie outra venda.");
        confirmed(r);
        pending(r);
        version(r, v);
        if (v.cancel.some((i) => find(r.items, i.itemId).package) || v.add.some((i) => i.itemKind === "package"))
          fail("validation_failed", "cancel", "As doses do pacote saem pelo cancelamento");
        const rows = cancellation(db(), r, v.cancel),
          added = priceItems(db(), s, r.unitId, v.add);
        const newTotal = cents(r.total) - sum(rows.map((i) => i.amount)) + sum(added.map((i) => i.total));
        if (C.refundDueCents(cents(r.paidTotal), cents(r.refundedTotal), cents(r.refundPendingTotal), newTotal) > 0n)
          fail(
            "sale.exchange_requires_refund",
            "add",
            "O novo total é menor que o valor pago. Peça cancelamento com devolução.",
          );
        applyCancellation(db(), r, rows);
        cancelSentTerms(db(), s, r);
        r.items.push(...added);
        recalc(db(), r);
        const grossAdded = added.reduce((n, i) => n + cents(i.listPrice) * BigInt(i.quantity), 0n);
        if (
          grossAdded === 0n
            ? C.percentToBasisPoints(discountLimit(db(), s, r.unitId)) < 10000n
            : exceedsLimit(db(), s, {
                unitId: r.unitId,
                grossTotal: money(grossAdded),
                discountTotal: money(sum(added.map((i) => i.discountAmount))),
              })
        )
          fail("sale.over_discount_limit");
        addEntitlements(db(), r, added);
        if (!r.authorIds.includes(s.user.id)) r.authorIds.push(s.user.id);
        return touch(r);
      });
    },
    async changeBeneficiary(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.EntitlementBeneficiaryRequestSchema, input);
      return atomic(db(), () => {
        const e = find(db().entitlements, key),
          r = get(e.saleId, "sales.write");
        confirmed(r);
        if (e.status !== "pending") fail("sale.entitlement_not_cancellable");
        e.beneficiary = person(s, v.beneficiaryPersonId, true);
        r.version++;
        return e;
      });
    },
    async createRequest(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleRequestCreateRequestSchema, input);
      return atomic(db(), () => {
        const sale = get(key, "sales.write");
        confirmed(sale);
        pending(sale);
        version(sale, v);
        const r = requestBase(s, sale, v.kind);
        r.reason = v.reason;
        if (v.kind === "payment_correction") {
          if (sale.company) fail("sale.invalid_transition");
          const p = find(sale.payments, v.paymentId),
            cs = find(db().sessions, p.sessionId);
          if (p.corrected) fail("sale.invalid_transition");
          if (cs.status !== "open") fail("cash.session_not_open");
          if (sale.refunds.some((r) => r.paymentId === p.id && r.status !== "rerouted"))
            fail("sale.invalid_transition");
          r.payment = clone(p);
        } else {
          const rows = cancellation(db(), sale, v.items);
          db().packageCancellationDoses[r.id] = Object.fromEntries(
            v.items.filter((i) => i.entitlementIds).map((i) => [i.itemId, i.entitlementIds!]),
          );
          r.items = rows.map(({ itemId, itemName, beneficiaryName, quantity, amount }) => ({
            itemId,
            itemName,
            beneficiaryName,
            quantity,
            amount,
          }));
          const plan = validateRefundPlan(sale, r.items, v.refundPlan);
          if (sale.company) assertInvoiceReduction(db(), sale, cents(plan.newTotal));
          Object.assign(r, plan);
          if (v.pixKey && !v.refundPlan.some((p) => p.method === "pix" || p.method === "bank_transfer"))
            fail("validation_failed", "pixKey");
          r.hasPixKey = !!v.pixKey;
          if (v.pixKey) {
            db().requestMasks[r.id] = `•••• ${v.pixKey.slice(-4)}`;
            db().paymentKeys[r.id] = v.pixKey;
          }
        }
        sale.requests.push(r);
        return r;
      });
    },
    async requests(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SaleRequestListQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      if (q.awaitingMyApproval && !s.permissions.includes("sales.approve")) return { items: [], nextCursor: null };
      return page(
        db()
          .sales.filter((r) => r.unitId === q.unitId)
          .flatMap((sale) =>
            sale.requests.filter(
              (r) =>
                (!q.status || r.status === q.status) &&
                (!q.kind || r.kind === q.kind) &&
                (!q.awaitingMyApproval ||
                  (r.status === "pending" && r.requested.userId !== s.user.id && !sale.authorIds.includes(s.user.id))),
            ),
          ),
        q,
      );
    },
    async approveRequest(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.SaleRequestApproveRequestSchema, input);
      return atomic(db(), () => {
        const { sale, r } = request(key);
        unit(s, sale.unitId, "sales.approve", false);
        other(sale, r);
        const touched = r.kind === "payment_correction" ? [r.payment?.id] : r.refundPlan.map((p) => p.paymentId);
        if (sale.payments.some((p) => touched.includes(p.id) && p.received.userId === s.user.id))
          fail(
            "sale.self_approval",
            undefined,
            "Você recebeu este pagamento: a correção ou a devolução dele é decidida por outra pessoa.",
          );
        if (r.status !== "pending") fail("sale.invalid_transition");
        version(sale, { version: v.saleVersion });
        version(sale, { version: r.saleVersion });
        if (r.kind === "discount") {
          if (sale.payer) person(s, sale.payer.personId);
          const pricing = contractPricing(db(), s, sale.unitId, sale, false);
          for (const i of sale.items) {
            checkPackageDraft(db(), s, sale, i);
            if (i.beneficiary) person(s, i.beneficiary.personId, true);
            let price: string | undefined;
            try {
              price =
                pricing?.find(i) || pricing?.payer === "company"
                  ? pricing.find(i)?.price
                  : currentPrice(db(), s, sale.unitId, i.itemKind, i.itemId).price;
            } catch {
              fail("sale.price_changed");
            }
            if (price !== i.listPrice) fail("sale.price_changed");
          }
          if (exceedsLimit(db(), s, sale)) fail("sale.over_discount_limit");
          if (sale.status !== "awaiting_approval") fail("sale.invalid_transition");
          confirmSale(db(), s, sale);
        } else if (r.kind === "payment_correction") {
          const p = find(sale.payments, r.payment!.id),
            cs = find(db().sessions, p.sessionId);
          if (cs.status !== "open") fail("cash.session_not_open");
          if (p.method !== "cash" && db().titles.some((t) => t.paymentId === p.id && t.status === "settled"))
            fail("finance.invalid_transition");
          if (p.corrected) fail("sale.invalid_transition");
          p.corrected = { ...stamp(s), reason: r.reason! };
          if (p.method === "cash") post(db(), "reversal", p.id);
          db()
            .titles.filter((t) => t.paymentId === p.id)
            .forEach((t) => {
              t.status = "cancelled";
              t.remaining = "0.00";
            });
          sale.version++;
        } else if (r.kind === "package_swap") {
          const swap = r.swap ?? fail("sale.invalid_transition");
          const dose = find(db().entitlements, swap.entitlementId);
          if (
            dose.saleId !== sale.id ||
            !dose.package ||
            dose.status !== "pending" ||
            dose.vaccineId !== swap.fromVaccineId
          )
            fail("sale.entitlement_not_cancellable");
          const from = find(getSuppliesStore(s).vaccines, dose.vaccineId),
            to = find(getSuppliesStore(s).vaccines, swap.toVaccineId);
          if (to.status !== "active") fail("validation_failed", "vaccineId");
          if (!from.cardGroup || from.cardGroup !== to.cardGroup) fail("package.swap_other_line");
          dose.vaccineId = to.id;
          dose.vaccineName = to.name;
          sale.version++;
        } else {
          const rows = cancellation(
            db(),
            sale,
            r.items.map((i) => ({ ...i, entitlementIds: db().packageCancellationDoses[r.id]?.[i.itemId] })),
          );
          const checked = validateRefundPlan(sale, rows, r.refundPlan);
          if (checked.newTotal !== r.newTotal) fail("resource.version_conflict");
          if (sale.company) reduceInvoice(db(), s, sale, cents(checked.newTotal), `Cancelamento aprovado: ${r.reason}`);
          applyCancellation(db(), sale, rows);
          cancelSentTerms(db(), s, sale);
          for (const plan of r.refundPlan) {
            const f: StoredSale["refunds"][number] = {
              requestId: r.id,
              id: id(),
              saleId: sale.id,
              saleNumber: sale.number!,
              unitId: sale.unitId,
              paymentId: plan.paymentId,
              paymentMethod: plan.paymentMethod,
              method: plan.method,
              amount: plan.amount,
              status: "pending",
              pixKeyMasked:
                plan.method === "pix" || plan.method === "bank_transfer" ? (db().requestMasks[r.id] ?? null) : null,
              reversalNsu: null,
              receiptNumber: null,
              created: stamp(s),
              executed: null,
              rerouted: null,
            };
            sale.refunds.push(f);
            if (db().paymentKeys[r.id]) db().paymentKeys[f.id] = db().paymentKeys[r.id]!;
          }
          if (sale.items.every((i) => i.quantity === i.cancelledQuantity)) {
            sale.status = "cancelled";
            sale.cancelled = { ...stamp(s), reason: r.reason! };
          }
          sale.version++;
        }
        r.status = "approved";
        r.hasPixKey = false;
        delete db().requestMasks[r.id];
        delete db().paymentKeys[r.id];
        r.decided = stamp(s);
        r.decisionNote = v.note;
        recalc(db(), sale);
        return r;
      });
    },
    async rejectRequest(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.SaleRequestRejectRequestSchema, input);
      return atomic(db(), () => {
        const { sale, r } = request(key);
        unit(s, sale.unitId, "sales.approve", false);
        other(sale, r);
        if (r.status !== "pending") fail("sale.invalid_transition");
        r.status = "rejected";
        r.hasPixKey = false;
        delete db().requestMasks[r.id];
        delete db().paymentKeys[r.id];
        r.decided = stamp(s);
        r.decisionNote = v.reason;
        if (r.kind === "discount") sale.status = "draft";
        sale.version++;
        return r;
      });
    },
    async withdrawRequest(key) {
      await authorize(s, "sales.write");
      return atomic(db(), () => {
        const { sale, r } = request(key);
        if (r.requested.userId !== s.user.id) fail("access.forbidden");
        if (r.status !== "pending") fail("sale.invalid_transition");
        r.status = "withdrawn";
        r.hasPixKey = false;
        delete db().requestMasks[r.id];
        delete db().paymentKeys[r.id];
        r.decided = stamp(s);
        if (r.kind === "discount") sale.status = "draft";
        sale.version++;
        return r;
      });
    },
    async refunds(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SaleRefundListQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      return page(
        db()
          .sales.filter((r) => r.unitId === q.unitId)
          .flatMap((r) => r.refunds)
          .filter((r) => !q.status || r.status === q.status),
        q,
      );
    },
    async executeRefund(key, input) {
      await authorize(s, "sales.write");
      const v = parse(C.SaleRefundExecuteRequestSchema, input);
      return atomic(db(), () => {
        const { sale, r } = refund(key);
        unit(s, sale.unitId, "sales.write", false);
        if (r.status !== "pending") fail("sale.invalid_transition");
        const payment = find(sale.payments, r.paymentId);
        const paymentTitles = db().titles.filter(
          (t) => t.paymentId === payment.id && ["counter_pix", "counter_transfer"].includes(t.origin),
        );
        if (
          ["pix", "bank_transfer"].includes(payment.method) &&
          (!paymentTitles.length || paymentTitles.some((t) => t.status !== "settled"))
        )
          fail("sale.payment_unconfirmed");
        if (r.method === "cash") {
          const cs = ownSession(db(), s, r.unitId);
          db().refundSessions[r.id] = cs.id;
          post(db(), "refund", r.id);
        } else if (r.method === "card_reversal") {
          if (!v.reversalNsu) fail("validation_failed", "reversalNsu", "Informe o NSU do estorno da maquininha.");
          r.reversalNsu = v.reversalNsu;
          let left = cents(r.amount);
          const titles = db()
            .titles.filter((t) => t.paymentId === r.paymentId && t.origin === "card" && t.status === "open")
            .sort((a, b) => b.installment - a.installment);
          for (const t of titles) {
            if (left < cents(t.gross)) break;
            left -= cents(t.gross);
            t.status = "cancelled";
            t.remaining = "0.00";
          }
          if (left > 0n) {
            const acquirer = find(db().acquirers, payment.acquirerId!);
            db().titles.push({
              id: id(),
              paymentId: payment.id,
              refundId: r.id,
              accountId: acquirer.settlementAccount.id,
              unitId: r.unitId,
              origin: "acquirer_debit",
              direction: "payable",
              counterparty: { kind: "acquirer", id: acquirer.id, name: acquirer.name },
              installment: 1,
              gross: money(left),
              fee: "0.00",
              net: money(left),
              remaining: money(left),
              status: "open",
              dueOn: day(s, r.unitId),
              feeRule: null,
            });
          }
        } else {
          db().titles.push({
            id: id(),
            paymentId: null,
            refundId: r.id,
            accountId: null,
            unitId: r.unitId,
            origin: "refund",
            direction: "payable",
            counterparty: { kind: "person", id: sale.payer!.personId, name: sale.payer!.name },
            installment: 1,
            gross: r.amount,
            fee: "0.00",
            net: r.amount,
            remaining: r.amount,
            status: "open",
            dueOn: day(s, r.unitId),
            feeRule: null,
          });
          r.status = "sent_to_finance";
        }
        if (r.method === "cash" || r.method === "card_reversal") {
          r.status = "done";
          r.executed = stamp(s);
          if (r.method === "cash") r.receiptNumber = nextReceipt(db(), r.unitId, "refund");
        }
        touch(sale);
        return r;
      });
    },
    async rerouteRefund(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.SaleRefundRerouteRequestSchema, input);
      return atomic(db(), () => {
        const { sale, r } = refund(key);
        unit(s, sale.unitId, "sales.approve", false);
        const sourceRequest = r.requestId
          ? find(sale.requests, r.requestId)
          : sale.requests.find(
              (q) => q.kind === "cancellation" && q.refundPlan.some((p) => p.paymentId === r.paymentId),
            );
        if (sale.authorIds.includes(s.user.id) || sourceRequest?.requested.userId === s.user.id)
          fail("sale.self_approval");
        if (sourceRequest?.decided?.userId === s.user.id)
          fail(
            "sale.self_approval",
            undefined,
            "Você aprovou este cancelamento: a troca da forma da devolução é feita por outra pessoa.",
          );
        if (r.status !== "pending") fail("sale.invalid_transition");
        if (v.method === "cash" && r.method === "cash")
          fail("validation_failed", "method", "Escolha uma forma diferente da atual.");
        if (v.method === "cash" && v.pixKey) fail("validation_failed", "pixKey");
        r.status = "rerouted";
        r.pixKeyMasked = null;
        delete db().paymentKeys[r.id];
        r.rerouted = { ...stamp(s), reason: v.reason };
        db()
          .titles.filter((t) => t.refundId === r.id)
          .forEach((t) => {
            t.status = "cancelled";
            t.remaining = "0.00";
          });
        const next: C.SaleRefund = {
          ...r,
          id: id(),
          method: v.method,
          status: "pending",
          pixKeyMasked: v.method !== "cash" && v.pixKey ? `•••• ${v.pixKey.slice(-4)}` : null,
          created: stamp(s),
          rerouted: null,
        };
        sale.refunds.push(next);
        if (v.method !== "cash" && v.pixKey) db().paymentKeys[next.id] = v.pixKey;
        touch(sale);
        return next;
      });
    },
    async entitlements(input) {
      await authorize(s, "sales.read");
      const q = parse(C.DoseEntitlementListQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      refreshPackageDates(db());
      /** (0.37.0) A dose de outra unidade vale nesta: a avulsa no mesmo CNPJ, a de pacote nas que a versão autoriza. */
      const usableHere = (e: C.DoseEntitlement) => {
        if (e.soldUnitId === q.unitId) return true;
        const sold = s.units.find((u) => u.id === e.soldUnitId);
        const here = s.units.find((u) => u.id === q.unitId);
        if (!sold || !here || sold.legalEntityId !== here.legalEntityId) return false;
        if (!e.package) return true;
        const item = db()
          .sales.find((v) => v.id === e.saleId)
          ?.items.find((v) => v.id === e.saleItemId);
        return !!db()
          .packages.find((p) => p.id === e.package?.packageId)
          ?.versions.find((v) => v.id === item?.package?.versionId)
          ?.units.some((u) => u.id === q.unitId);
      };
      return page(
        db().entitlements.filter(
          (e) =>
            (q.entitlementId ? e.id === q.entitlementId && usableHere(e) : e.soldUnitId === q.unitId) &&
            (!q.saleId || e.saleId === q.saleId) &&
            (!q.personId || e.beneficiary?.personId === q.personId) &&
            (!q.status || e.status === q.status),
        ),
        q,
      );
    },
    async printPaymentReceipt(key, paymentId) {
      await authorize(s, "sales.write");
      const r = get(key, "sales.write"),
        p = find(r.payments, paymentId);
      if (p.corrected) fail("sale.invalid_transition");
      return receipt(r, p, "payment");
    },
    async printRefundReceipt(key) {
      await authorize(s, "sales.write");
      const { sale, r } = refund(key);
      unit(s, sale.unitId, "sales.write", false);
      if (!r.receiptNumber) fail("resource.not_found");
      return receipt(sale, r, "refund");
    },
    async summary(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SalesSummaryQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      const approver = s.permissions.includes("sales.approve");
      const received = q.groupBy === "operator" || q.groupBy === "method";
      if (["method", "operator", "cancellations", "cash_differences"].includes(q.groupBy)) {
        await authorize(s, "sales.approve");
        unit(s, q.unitId, "sales.approve");
      }
      if (q.to < q.from) fail("validation_failed", "to", "O fim do período vem depois do início");
      if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 + 1 > 366)
        fail("validation_failed", "from", "Consulte até 366 dias por vez");
      const inRange = (date: string) => date >= q.from && date <= q.to;
      const atRange = (at: string) => inRange(day(s, q.unitId, at));
      const blind = (sessionId?: string) =>
        db().sessions.some((c) => c.id === sessionId && c.operator.userId === s.user.id && c.status !== "closed");
      const rows = new Map<string, C.SalesSummary["rows"][number]>();
      const add = (key: string, label: string, total: string, count = 1, refunded = "0.00") => {
        const r = rows.get(key) ?? { key, label, count: 0, total: "0.00", refunded: received ? "0.00" : null };
        r.count += count;
        r.total = money(cents(r.total) + cents(total));
        if (received) r.refunded = money(cents(r.refunded!) + cents(refunded));
        rows.set(key, r);
      };
      if (q.groupBy === "cash_differences") {
        for (const c of db().sessions.filter(
          (c) =>
            c.unitId === q.unitId &&
            c.status === "closed" &&
            c.difference &&
            cents(c.difference) !== 0n &&
            inRange(c.businessDate),
        ))
          add(c.operator.userId!, c.operator.name ?? "Operador", c.difference!);
      } else
        for (const sale of db().sales.filter((r) => r.unitId === q.unitId)) {
          if (q.groupBy === "cancellations") {
            const approved = sale.requests.filter((r) => r.kind === "cancellation" && r.status === "approved");
            for (const r of approved.filter((r) => r.decided && atRange(r.decided.at)))
              add(r.requested.userId!, r.requested.name ?? "Operador", money(sum(r.items.map((i) => i.amount))));
            if (!approved.length && sale.status === "cancelled" && sale.cancelled && atRange(sale.cancelled.at))
              add(
                sale.cancelled.userId!,
                sale.cancelled.name ?? "Operador",
                money(
                  sale.items.reduce(
                    (a, i) => a + cents(i.listPrice) * BigInt(i.quantity) - cents(i.discountAmount),
                    0n,
                  ),
                ),
              );
          } else if (received) {
            for (const p of sale.payments.filter((p) => !p.corrected && atRange(p.received.at) && !blind(p.sessionId)))
              add(
                q.groupBy === "operator" ? p.received.userId! : p.method,
                q.groupBy === "operator" ? (p.received.name ?? "Operador") : C.PAYMENT_METHOD_LABELS[p.method],
                p.amount,
              );
            for (const r of sale.refunds.filter(
              (r) => r.status === "done" && r.executed && atRange(r.executed.at) && !blind(db().refundSessions[r.id]),
            )) {
              const method = r.method === "card_reversal" ? find(sale.payments, r.paymentId).method : r.method;
              add(
                q.groupBy === "operator" ? r.executed!.userId! : method,
                q.groupBy === "operator" ? (r.executed!.name ?? "Operador") : C.PAYMENT_METHOD_LABELS[method],
                "0.00",
                0,
                r.amount,
              );
            }
          } else if (
            sale.status === "confirmed" &&
            sale.confirmed &&
            atRange(sale.confirmed.at) &&
            (approver || sale.authorIds.includes(s.user.id))
          ) {
            if (q.groupBy === "day") {
              const date = day(s, q.unitId, sale.confirmed.at);
              add(date, date.split("-").reverse().join("/"), sale.total);
            } else
              for (const i of sale.items.filter((i) => i.quantity > i.cancelledQuantity))
                add(i.itemId, i.itemName, i.total, i.quantity - i.cancelledQuantity);
          }
        }
      const out = [...rows.values()].sort((a, b) =>
        q.groupBy === "day"
          ? a.key.localeCompare(b.key)
          : Number(
              cents(q.groupBy === "cash_differences" ? a.total : b.total) -
                cents(q.groupBy === "cash_differences" ? b.total : a.total),
            ),
      );
      return parse(C.SalesSummarySchema, { groupBy: q.groupBy, rows: out, total: money(sum(out.map((r) => r.total))) });
    },
    async alerts(input) {
      await authorize(s, "sales.read");
      const q = parse(C.SalesAlertQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      refreshPackageDates(db());
      const items: C.SalesAlert[] = [];
      const add = (kind: C.SalesAlertKind, refId: string, message: string, createdAt = now()) =>
        items.push({ kind, unitId: q.unitId, refId, message, createdAt });
      for (const r of db().sessions.filter((r) => r.unitId === q.unitId && r.status !== "closed")) {
        if (r.operator.userId === s.user.id && r.businessDate !== day(s, q.unitId))
          add("cash_session_day_over", r.id, "Caixa de outro dia: faça a sangria e o fechamento.", r.openedAt);
        if (s.permissions.includes("sales.approve") && r.operator.userId !== s.user.id) {
          if (r.status === "opening_review") add("cash_opening_review", r.id, "Abertura a recontar");
          if (r.status === "submitted") add("cash_closing_to_confirm", r.id, "Fechamento a conferir");
        }
      }
      for (const sale of db().sales.filter((r) => r.unitId === q.unitId)) {
        for (const item of sale.items.filter((i) => i.package)) {
          const doses = db().entitlements.filter((d) => d.saleItemId === item.id && d.package);
          for (const d of doses.filter((d) => d.status === "pending"))
            if (Date.parse(now()) - Date.parse(d.package!.dueAt) > C.PACKAGE_DOSE_OVERDUE_DAYS * 86400000)
              add(
                "package_dose_overdue",
                sale.id,
                `${item.itemName}: ${d.vaccineName}, dose ${d.doseIndex}, está atrasada há mais de ${C.PACKAGE_DOSE_OVERDUE_DAYS} dias.`,
                d.package!.dueAt,
              );
          const last =
            applicationsStore.applications
              .filter((a) => !a.reversed && doses.some((d) => d.id === a.entitlementId))
              .map((a) => a.applied.at)
              .sort()
              .at(-1) ?? sale.confirmed?.at;
          if (
            last &&
            doses.some((d) => !["applied", "cancelled"].includes(d.status)) &&
            Date.parse(now()) - Date.parse(last) >= C.PACKAGE_STALLED_DAYS * 86400000
          )
            add(
              "package_stalled",
              sale.id,
              `${item.itemName}: pacote parado há ${C.PACKAGE_STALLED_DAYS} dias ou mais.`,
              last,
            );
        }
        if (
          sale.customerKind === "person" &&
          sale.status === "confirmed" &&
          sale.paidTotal === "0.00" &&
          sale.confirmed &&
          Date.parse(now()) - Date.parse(sale.confirmed.at) > 86400000
        )
          add("sale_unpaid_24h", sale.id, "Venda sem pagamento há mais de 24 horas", sale.confirmed.at);
        if (s.permissions.includes("sales.write"))
          sale.refunds
            .filter((r) => r.status === "pending")
            .forEach((r) => add("refund_to_execute", r.id, "Devolução a executar"));
        if (s.permissions.includes("sales.approve") && !sale.authorIds.includes(s.user.id))
          sale.requests
            .filter((r) => r.status === "pending" && r.requested.userId !== s.user.id)
            .forEach((r) => add("sale_request_pending", r.id, "Pedido aguardando sua aprovação"));
      }
      if (s.permissions.includes("sales.approve") || s.permissions.includes("finance.write"))
        db()
          .transfers.filter(
            (t) => t.unitId === q.unitId && t.status === "pending_receipt" && t.created.userId !== s.user.id,
          )
          .forEach((t) =>
            t.kind === "cash_supply"
              ? add("cash_supply_to_confirm", t.id, "Suprimento aguardando entrega", t.created.at)
              : add("cash_withdrawal_to_receive", t.id, "Sangria a receber no cofre", t.created.at),
          );
      return { items };
    },
  };
}
