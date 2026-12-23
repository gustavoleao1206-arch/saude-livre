import * as C from "@sl/contracts";
import { choiceRequest, savedChoice, type ContractChoice } from "@/features/packages/contract/choice";
import { moneyInput, parseBrazilianMoney } from "@/features/purchases/money";

export type Person = { personId: string; name: string };
export type Stock = C.SaleContext["vaccines"][number];
export type Contexts = ReadonlyMap<string, C.SaleContext>;
export type Discount = { kind: C.DiscountKind; value: string };
export const countLabel = (count: number, singular: string, plural = singular + "s") =>
  count + " " + (count === 1 ? singular : plural);
export type Row = {
  key: string;
  sourceAppointmentItemId?: string;
  packageQuote?: C.PackageQuote;
  /** (ADR-0065) Quem contrata, representa e assume a dívida deste pacote. */
  parties?: ContractChoice | null;
  itemKind: C.SaleItemKind;
  itemId: string;
  itemName: string;
  quantity: string;
  beneficiary: Person | null;
  intent: C.SaleItemIntent | null;
  discount: Discount;
};
export type Cart = {
  customerKind: C.SaleCustomerKind;
  payer: Person | null;
  contractId: string;
  /** (ADR-0067) O convênio da venda à pessoa. Ausente: a venda nunca teve um; nulo: a pessoa tirou. */
  agreement?: { contractId: string; confirmed: boolean } | null;
  rows: Row[];
  discount: Discount;
  notes: string;
};

export const asPerson = (p: Pick<C.PatientRef, "id" | "displayName">): Person => ({
  personId: p.id,
  name: p.displayName,
});

function asDiscount(d?: C.DiscountValue | null): Discount {
  return d ? { kind: d.kind, value: moneyInput(d.value) } : { kind: "percent", value: "" };
}
export function asCart(sale?: C.Sale): Cart {
  return {
    customerKind: sale?.customerKind ?? "person",
    contractId: sale?.company?.contractId ?? "",
    ...(sale?.agreement && { agreement: { contractId: sale.agreement.contractId, confirmed: true } }),
    payer: sale?.payer ?? null,
    discount: asDiscount(sale?.saleDiscount),
    notes: sale?.notes ?? "",
    rows:
      sale?.items.map((item) => {
        const { id, itemId, itemKind, itemName, quantity, beneficiary, intent, discount } = item;
        const { sourceAppointmentItemId, packageQuote } = item;
        const parties = savedChoice(item);
        return {
          key: id,
          itemId,
          itemKind,
          itemName,
          quantity: String(quantity),
          beneficiary,
          intent,
          discount: asDiscount(discount),
          sourceAppointmentItemId,
          ...(packageQuote && { packageQuote }),
          ...(parties && { parties }),
        };
      }) ?? [],
  };
}

const peopleIn = ({ payer, rows }: Cart) =>
  [payer, ...rows.map((r) => r.beneficiary)].flatMap((p) => (p ? [p.personId] : []));
/** (ADR-0067) O direito ao convênio foi conferido para quem estava na venda: gente nova pede outra confirmação. */
export function recheckAgreement(before: Cart, after: Cart, was: Person | null, now: Person | null): Cart {
  if (!after.agreement?.confirmed || after.agreement !== before.agreement) return after;
  // A pessoa escolhida para os próximos itens também conta: é dela que se confere o direito antes do primeiro item.
  const known = new Set([...peopleIn(before), was?.personId]);
  return [...peopleIn(after), ...(now ? [now.personId] : [])].every((id) => known.has(id))
    ? after
    : { ...after, agreement: { ...after.agreement, confirmed: false } };
}

export type Choice = Pick<C.SaleCurrentPrice, "itemId" | "itemKind" | "itemName">;
export function newRow(item: Choice, key: string, person: Person | null): Row {
  const { itemId, itemName, itemKind } = item;
  return {
    key,
    itemId,
    itemName,
    itemKind,
    quantity: "1",
    discount: asDiscount(),
    beneficiary: itemKind === "service" ? null : person,
    intent: itemKind === "vaccine" ? "scheduled" : null,
  };
}
export const itemKey = (item: Pick<Choice, "itemId" | "itemKind">) => item.itemKind + ":" + item.itemId;
export const available = (stock: Stock) => Math.max(0, stock.available - stock.promised) + stock.ownReserved;

/** O preço que a venda usa: o da tabela da clínica ou o do contrato (com a tabela da clínica ao lado). */
export type Price = C.SaleCurrentPrice & { agreement?: { name: string; number: number; regularPrice: string | null } };
/** A tabela da clínica com os itens do convênio pelo preço dele. O que ficou fora do convênio segue a clínica. */
export function agreementPrices(prices: C.SaleCurrentPrice[], agreement?: C.SaleAgreement): Price[] {
  if (!agreement) return prices;
  const table = new Map<string, Price>(prices.map((p) => [itemKey(p), p]));
  for (const { itemKind, itemId, itemName, price, regularPrice } of agreement.items) {
    const regular = table.get(itemKey({ itemKind, itemId }));
    table.set(itemKey({ itemKind, itemId }), {
      itemKind,
      itemId,
      itemName,
      price,
      source: regular?.source ?? "network",
      validFrom: regular?.validFrom ?? new Date(0).toISOString(),
      unitPriceOlderThanNetwork: false,
      agreement: { name: agreement.companyName, number: agreement.contractNumber, regularPrice },
    });
  }
  return [...table.values()];
}
/** A tabela que vale hoje no contrato da empresa, com o preço próprio da unidade antes do geral. */
export function contractPrices(contract: C.CompanyContract, unitId: string): Price[] {
  const items = contract.priceTables.find((t) => t.current)?.items ?? [];
  return [...new Map(items.map((i) => [itemKey(i), i])).values()].flatMap((i) => {
    const own = C.contractPriceFor(items, i, unitId);
    return own
      ? [
          {
            itemKind: own.itemKind,
            itemId: own.itemId,
            itemName: own.itemName,
            price: own.price,
            source: "network" as const,
            validFrom: contract.createdAt,
            unitPriceOlderThanNetwork: false,
          },
        ]
      : [];
  });
}

function readDiscount(d: Discount, base: bigint) {
  if (!d.value.trim()) return { amount: 0n, input: null };
  try {
    const value = parseBrazilianMoney(d.value);
    const input = C.DiscountRequestSchema.parse({ kind: d.kind, value });
    const amount = input.kind === "amount" ? C.moneyToCents(value) : C.percentOfCents(base, value);
    if (amount > base) return { error: "O desconto ultrapassa o valor disponível." };
    return { amount, input: value === "0.00" ? null : input };
  } catch {
    return {
      error:
        d.kind === "amount"
          ? "Informe o desconto em reais, como 10,50."
          : "Use um percentual entre 0 e 100, com até duas casas decimais.",
    };
  }
}

/**
 * Mesmas bases, limites e rateio de centavos do cálculo de venda. A API relê os preços e decide a alçada.
 * Sem `contracting` (tela anterior), as escolhas da contratação não vão no pedido e o servidor mantém as gravadas.
 */
export function quote(cart: Cart, prices: Price[], limit: string, unitId: string, contracting = false) {
  const table = new Map(prices.map((p) => [itemKey(p), p]));
  const items: C.SaleItemRequest[] = [];
  const amounts: bigint[] = [];
  let gross = 0n;
  for (const row of cart.rows) {
    const p = table.get(itemKey(row));
    if (!p) return { error: row.itemName + " sem preço na tabela atual." };
    if (!/^\d+$/.test(row.quantity) || Number(row.quantity) < 1 || Number(row.quantity) > C.MAX_DOSES_PER_ITEM)
      return { error: row.itemName + " requer de 1 a " + C.MAX_DOSES_PER_ITEM + " unidades." };
    const base = C.moneyToCents(p.price) * BigInt(row.quantity);
    const own = readDiscount(row.discount, base);
    if (own.amount === undefined) return { error: row.itemName + " · " + own.error };
    if (p.agreement && own.input)
      return { error: row.itemName + " · o preço do convênio não aceita outro desconto. Tire o desconto do item." };
    gross += base;
    amounts.push(base - own.amount);
    items.push({
      ...(row.packageQuote && !p.agreement && { packageQuote: row.packageQuote }),
      ...(row.sourceAppointmentItemId && { sourceAppointmentItemId: row.sourceAppointmentItemId }),
      ...(contracting &&
        row.itemKind === "package" && { parties: choiceRequest(row.parties, row.beneficiary?.personId) }),
      itemId: row.itemId,
      itemKind: row.itemKind,
      quantity: Number(row.quantity),
      intent: row.intent,
      beneficiaryPersonId: row.beneficiary?.personId ?? null,
      discount: own.input,
    });
  }
  if (!C.MONEY_PATTERN.test(C.centsToMoney(gross))) return { error: "Total acima do limite por venda." };
  const net = amounts.reduce((a, b) => a + b, 0n);
  const sale = readDiscount(cart.discount, net);
  if (sale.amount === undefined) return { error: sale.error };
  if (sale.input && cart.rows.some((row) => table.get(itemKey(row))?.agreement))
    return { error: "O preço do convênio não aceita outro desconto. Tire o desconto na venda." };
  const total = net - sale.amount,
    discount = gross - total;
  const shares = C.allocateLargestRemainder(sale.amount, amounts);
  const totals = {
    gross: C.centsToMoney(gross),
    discount: C.centsToMoney(discount),
    total: C.centsToMoney(total),
    lines: amounts.map((v, i) => C.centsToMoney(v - shares[i]!)),
    effective: C.effectiveDiscountPercent(discount, gross),
    approval: gross > 0n && (total === 0n || discount * 10000n > gross * C.percentToBasisPoints(limit)),
  };
  if (cart.agreement && !cart.agreement.confirmed)
    return { totals, error: "Confirme que a pessoa tem direito ao convênio." };
  const parsed = C.SaleCreateRequestSchema.safeParse({
    unitId,
    customerKind: cart.customerKind,
    contractId: cart.contractId || null,
    ...(cart.agreement !== undefined && {
      agreement: cart.agreement && { contractId: cart.agreement.contractId, eligibilityConfirmed: true },
    }),
    payerPersonId: cart.payer?.personId ?? null,
    items,
    saleDiscount: sale.input,
    notes: cart.notes.trim() || null,
  });
  return parsed.success ? { totals, input: parsed.data } : { totals, error: parsed.error.issues[0]?.message };
}
export type Quote = ReturnType<typeof quote>;

const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

export function catalogSearch(prices: Price[], stock: Stock[], query: string, company: boolean) {
  const byKey = new Map<string, Choice>();
  for (const p of prices) byKey.set(itemKey(p), p);
  for (const v of stock) {
    const choice: Choice = { itemId: v.vaccineId, itemName: v.vaccineName, itemKind: "vaccine" };
    if (!byKey.has(itemKey(choice))) byKey.set(itemKey(choice), choice);
  }
  const byId = new Map(stock.map((v) => [v.vaccineId, v]));
  const words = normalize(query).trim().split(/\s+/);
  const code = C.parseGs1(query.trim());
  const scanning = code.format !== "unknown" || /^\d{8,}$/.test(query.trim());
  const results = [...byKey.values()]
    .filter((p) => !company || p.itemKind !== "package")
    .flatMap((p) => {
      const v = p.itemKind === "vaccine" ? byId.get(p.itemId) : undefined;
      const fullName = normalize(p.itemName + " " + C.SALE_ITEM_KIND_LABELS[p.itemKind]);
      const matches = (text: string) => words.every((word) => text.includes(word));
      const products =
        v?.products.filter((product) =>
          scanning
            ? !!code.gtin && !code.problems.length && C.gtin14(product.gtin) === code.gtin
            : matches(fullName + " " + normalize(product.name)),
        ) ?? [];
      return products.length || (!scanning && matches(fullName)) ? [{ item: p, products, stock: v }] : [];
    });
  if (scanning && (results.length !== 1 || results[0]!.products.length !== 1))
    return {
      results: [],
      issue: "Código inválido, ambíguo ou sem apresentação cadastrada. Confira o código ou procure pelo nome.",
    };
  return { results };
}

export function matchingRights(row: Choice, context?: C.SaleContext, included?: readonly string[]) {
  return (
    context?.entitlements.filter(
      (e) =>
        !e.package?.expired &&
        ["pending", "scheduled", "reserved"].includes(e.status) &&
        (row.itemKind === "vaccine"
          ? e.vaccineId === row.itemId
          : row.itemKind === "package" && (e.package?.packageId === row.itemId || !!included?.includes(e.vaccineId))),
    ) ?? []
  );
}

/** Uma reserva só cobre doses do próprio beneficiário e só uma vez, mesmo com linhas repetidas. */
export function immediateIssues(rows: Row[], contexts: Contexts) {
  const problems = new Map<string, string>(),
    used = new Map<string, number>(),
    reserved = new Map<string, number>();
  for (const row of rows) {
    if (row.itemKind !== "vaccine" || row.intent !== "immediate") continue;
    const id = row.itemId,
      person = row.beneficiary?.personId ?? "";
    const v = contexts.get(person)?.vaccines.find((s) => s.vaccineId === id);
    if (!v) {
      problems.set(row.key, "Disponibilidade ainda não verificada.");
      continue;
    }
    const ownKey = id + ":" + person;
    const remaining = reserved.get(ownKey) ?? v.ownReserved;
    const count = Number(row.quantity);
    const freeUsed = (used.get(id) ?? 0) + Math.max(0, count - remaining);
    if (freeUsed > Math.max(0, v.available - v.promised))
      problems.set(row.key, "Saldo insuficiente para aplicação imediata. Reduza a quantidade ou escolha Agendar.");
    reserved.set(ownKey, Math.max(0, remaining - count));
    used.set(id, freeUsed);
  }
  return problems;
}

export function itemIssues(rows: Row[], contexts: Contexts) {
  const problems = immediateIssues(rows, contexts),
    seen = new Set<string>();
  for (const row of rows) {
    const person = row.beneficiary?.personId;
    const exclusive = row.itemKind === "package" || row.intent === "immediate";
    if (!person || (!exclusive && !row.sourceAppointmentItemId)) continue;
    const key = person + ":" + itemKey(row);
    const context = contexts.get(person);
    if (row.sourceAppointmentItemId && context && !context.truncated) {
      const source = context.appointments.find((a) => a.itemIds.includes(row.sourceAppointmentItemId!));
      if (!source || source.vaccineIds[source.itemIds.indexOf(row.sourceAppointmentItemId)] !== row.itemId) {
        problems.set(row.key, "O compromisso mudou ou a dose já foi vendida. Confira a agenda antes de prosseguir.");
      } else if (row.intent === "immediate" && !["arrived", "in_service"].includes(source.status)) {
        problems.set(row.key, "Registre a chegada na agenda antes de aplicar agora.");
      }
    }
    if (seen.has(key)) problems.set(row.key, "O carrinho já contempla esta dose ou pacote para o paciente.");
    if (exclusive) seen.add(key);
    if (matchingRights(row, contexts.get(person)).some((e) => exclusive || e.status === "pending"))
      problems.set(row.key, "Este paciente já tem direito à dose ou ao pacote. Use a compra existente.");
  }
  return problems;
}

/** Só sugere itens ainda a vender. O atendimento e o uso das doses continuam na agenda. */
export function appointmentRows(
  appointment: C.AppointmentDetail,
  context: C.SaleContext,
  person: Person,
  today: string,
) {
  if (
    context.truncated ||
    appointment.date < today ||
    appointment.unitId !== context.unitId ||
    appointment.patient.id !== person.personId ||
    !["scheduled", "confirmed", "arrived", "in_service"].includes(appointment.status)
  )
    return [];
  const rows: Row[] = [];
  const current = context.appointments.find((a) => a.id === appointment.id);
  if (
    !current ||
    Date.parse(current.startsAt) !== Date.parse(appointment.startsAt) ||
    current.status !== appointment.status
  )
    return rows;
  for (const i of appointment.items) {
    if (i.status !== "open" || !i.toSell || i.entitlementId || i.package) continue;
    if (current.vaccineIds[current.itemIds.indexOf(i.id)] !== i.vaccine.id) continue;
    const row = newRow({ itemId: i.vaccine.id, itemName: i.vaccine.name, itemKind: "vaccine" }, i.id, person);
    row.sourceAppointmentItemId = i.id;
    if (matchingRights(row, context).length) continue;
    const v = context.vaccines.find((v) => v.vaccineId === row.itemId);
    if (
      appointment.date === today &&
      ["arrived", "in_service"].includes(appointment.status) &&
      v &&
      available(v) > rows.filter((r) => r.itemId === row.itemId).length
    )
      row.intent = "immediate";
    rows.push(row);
  }
  return rows;
}
