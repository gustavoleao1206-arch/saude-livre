import { resetNfeStore } from "@/mocks/fiscal/nfe-store";
import * as C from "@sl/contracts";
import type { z } from "zod";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

export const supplyId = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const roleIds = { network_admin: supplyId(901), unit_manager: supplyId(902), finance: supplyId(903) };
export type MockMembership = { roleId: string; unitId: string | null };
export const suppliesMockControls = {
  latencyMs: 150,
  now: undefined as string | undefined,
  memberships: {} as Record<string, MockMembership[]>,
};
export const now = () => new Date(suppliesMockControls.now ?? Date.now()).toISOString();
export function today(session: C.SessionContext, unitId = session.activeUnitId) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now()));
}
export function fail(code: C.ProblemCode, path?: string): never {
  throw new ProblemError(
    problemFromCode(code, path ? { errors: [{ path, message: C.problemCodeInfo(code).message }] } : {}),
  );
}
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ProblemError(
      problemFromCode("validation_failed", {
        errors: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      }),
    );
  return result.data;
}
export async function authorize(session: C.SessionContext, permission: C.PermissionCode, network = false) {
  await new Promise((resolve) => setTimeout(resolve, suppliesMockControls.latencyMs));
  if (!(network ? session.networkPermissions : session.permissions).includes(permission)) fail("access.forbidden");
}
export function version(row: { version: number }, input: C.VersionedRequest) {
  parse(C.VersionedRequestSchema, input);
  if (row.version !== input.version) fail("resource.version_conflict");
}
export function touch(row: { version: number; updatedAt: string }) {
  row.version++;
  row.updatedAt = now();
}
export function paginate<T extends { id: string }>(rows: T[], query: C.CursorQueryParsed) {
  const start = query.cursor ? rows.findIndex((r) => r.id === query.cursor) + 1 : 0;
  if (query.cursor && !start) fail("validation_failed", "cursor");
  const items = rows.slice(start, start + query.limit);
  return structuredClone({ items, nextCursor: start + items.length < rows.length ? items.at(-1)!.id : null });
}
export function noChanges(): never {
  throw new ProblemError(
    problemFromCode("validation_failed", { errors: [{ path: "", message: "Nenhuma alteração para salvar" }] }),
  );
}
export function assertChanges(row: object, data: object) {
  if (
    !Object.entries(data).some(
      ([key, value]) => key !== "version" && value !== undefined && value !== (row as Record<string, unknown>)[key],
    )
  )
    noChanges();
}
export const matches = (q: string | undefined, ...values: (string | null)[]) =>
  !q || values.some((v) => v?.toLocaleLowerCase("pt-BR").includes(q.toLocaleLowerCase("pt-BR")));
export const matchesCatalogName = (q: string | undefined, ...values: (string | null)[]) =>
  !q ||
  (!!C.normalizeCatalogName(q) &&
    values.some((v) => C.normalizeCatalogName(v ?? "").includes(C.normalizeCatalogName(q))));
export function matchesDigits(q: string | undefined, ...values: (string | null)[]) {
  const digits = q?.replace(/\D/g, "") ?? "";
  return digits.length >= 4 && values.some((v) => v?.includes(digits));
}
export interface SuppliesStore {
  stock?: import("./stock-state").StockState;
  /** (ADR-0060) O que a ficha do catálogo guarda: nomes alternativos, fotos, bulas, fichas clínicas e histórico. */
  catalog?: import("./catalog-workspace").CatalogState;
  vaccines: C.Vaccine[];
  products: C.VaccineProduct[];
  /** (ADR-0054 §11) Insumos da rede. */
  consumables: C.Consumable[];
  suppliers: C.Supplier[];
  orders: C.PurchaseOrder[];
  limits: C.PurchaseApprovalLimit[];
}
const stores = new Map<string, SuppliesStore>();
export function resetSuppliesStore() {
  stores.clear();
  resetNfeStore();
  suppliesMockControls.memberships = {};
  suppliesMockControls.now = undefined;
}
function seed(session: C.SessionContext): SuppliesStore {
  const base = { status: "active" as const, version: 1, createdAt: now(), updatedAt: now() };
  const vaccines = [
    "Influenza sintética",
    "Hepatite B sintética",
    "Tríplice viral sintética",
    "Vacina histórica sintética",
    "Tetraviral sintética",
    "Hexavalente sintética",
  ].map((name, i) =>
    C.VaccineSchema.parse({
      ...base,
      id: supplyId(i + 1),
      name,
      abbreviation: ["INF", "HB", "TV", "HIS", "TETRA", "HEXA"][i],
      cardGroup: ["influenza", "hepatitis_b", "mmr", null, "mmr", "hexa_penta"][i],
      alsoCovers: i === 4 ? ["varicella"] : i === 5 ? ["hepatitis_b"] : [],
      route: i === 2 || i === 4 ? "subcutaneous" : "intramuscular",
      productCount: 0,
      sipniCode: null,
      // As combinadas são registros históricos: preservam a massa ativa de vendas.
      status: i >= 3 ? "inactive" : "active",
    }),
  );
  const products = Array.from({ length: 6 }, (_, i) =>
    C.VaccineProductSchema.parse({
      ...base,
      id: supplyId(101 + i),
      vaccineId: vaccines[i % 3]!.id,
      vaccineName: vaccines[i % 3]!.name,
      sipniCode: null,
      rndsManufacturerCode: null,
      manufacturer: `Laboratório Exemplo ${i + 1}`,
      tradeName: `Apresentação sintética ${i + 1}`,
      anvisaRegistration: `123456789012${i}`,
      gtin: i === 0 ? "7891234567895" : null,
      dosesPerVial: i === 1 ? 10 : 1,
      vialsPerPack: 10,
      openVialHours: i === 1 ? 6 : null,
      storageMinC: 2,
      storageMaxC: 8,
      locked: i === 0,
      status: i === 5 ? "inactive" : "active",
    }),
  );
  const consumables = (
    [
      ["Seringa descartável 3 mL sintética", "application", "unit", "7890000000017"],
      ["Luva de procedimento M sintética", "ppe", "pair", null],
      ["Caixa de descarte 13 L sintética", "waste", "unit", null],
    ] as const
  ).map(([name, category, unit, gtin], i) =>
    C.ConsumableSchema.parse({
      id: supplyId(701 + i),
      name,
      category,
      unit,
      gtin,
      ncm: i === 0 ? "90183119" : null,
      cest: null,
      taxClassCode: null,
      status: "active",
      // A caixa de descarte ainda não tem movimento.
      locked: i < 2,
      version: 1,
    }),
  );
  const date = (days: number) =>
    new Date(Date.parse(`${today(session)}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const suppliers = Array.from({ length: 4 }, (_, i) =>
    C.SupplierSchema.parse({
      ...base,
      id: supplyId(201 + i),
      cnpj: ["55667788000186", "98XYZ76501DE04", "11444777000161", "45723174000110"][i],
      corporateName: `Distribuidora Sintética ${i + 1}`,
      tradeName: `Fornecedor Exemplo ${i + 1}`,
      contactName: "Contato fictício",
      contactEmail: "comercial@example.test",
      contactPhone: "+5582999998888",
    }),
  );
  const actor = { userId: "10000000-0000-4000-8000-000000000002", name: "Bruno Modelo", at: now() };
  const approver = { userId: "10000000-0000-4000-8000-000000000001", name: "Marina Exemplo", at: now() };
  const unit = session.units.find((u) => u.id === session.activeUnitId) ?? session.units[0]!;
  const orders = C.PURCHASE_ORDER_STATUSES.map((status, i) =>
    C.PurchaseOrderSchema.parse({
      id: supplyId(301 + i),
      number: i + 1,
      unitId: unit.id,
      unitName: unit.name,
      buyerCnpj: unit.legalEntityCnpj,
      supplier: {
        id: suppliers[0]!.id,
        name: suppliers[0]!.tradeName ?? suppliers[0]!.corporateName,
        cnpj: suppliers[0]!.cnpj,
      },
      status,
      total: "1500.00",
      notes: "Pedido sintético para demonstração",
      expectedOn: date(10),
      items: [
        {
          id: supplyId(401 + i),
          productId: products[0]!.id,
          vaccineName: products[0]!.vaccineName,
          productName: products[0]!.tradeName,
          manufacturer: products[0]!.manufacturer,
          packs: 10,
          packPrice: "150.0000",
          dosesPerPack: 10,
          doses: 100,
          receivedDoses: status === "received" ? 100 : ["partially_received", "closed"].includes(status) ? 40 : 0,
          lineTotal: "1500.00",
        },
      ],
      created: actor,
      editorIds: [],
      submitted: status === "draft" ? null : actor,
      approved: ["approved", "sent", "partially_received", "received", "closed"].includes(status) ? approver : null,
      lastRejection: null,
      sent: ["sent", "partially_received", "received", "closed"].includes(status) ? actor : null,
      cancelled: status === "cancelled" ? { ...actor, reason: "Demanda cancelada no exemplo" } : null,
      closed: status === "closed" ? { ...actor, reason: "Saldo encerrado no exemplo" } : null,
      allowedActions: [],
      approvalBlockedBy: null,
      splitOrderWarning: false,
      version: 1,
      updatedAt: now(),
    }),
  );
  return {
    vaccines,
    products,
    consumables,
    suppliers,
    orders,
    limits: [
      { roleId: roleIds.network_admin, roleName: "Administrador", scope: "network", configured: true, maxTotal: null },
      { roleId: roleIds.unit_manager, roleName: "Gerente", scope: "unit", configured: true, maxTotal: "20000.00" },
      { roleId: roleIds.finance, roleName: "Financeiro", scope: "network", configured: true, maxTotal: null },
    ],
  };
}
export function getSuppliesStore(session: C.SessionContext) {
  let db = stores.get(session.tenant.id);
  if (!db) {
    db = seed(session);
    stores.set(session.tenant.id, db);
  }
  return db;
}
/** SessionContext não contém vínculos: identidades sintéticas têm vínculos explícitos; testes podem compor vários. */
export function memberships(session: C.SessionContext): MockMembership[] {
  const override = suppliesMockControls.memberships[session.user.id];
  if (override) return override;
  const userId = session.user.id;
  if (userId === "10000000-0000-4000-8000-000000000001") return [{ roleId: roleIds.network_admin, unitId: null }];
  if (userId === "10000000-0000-4000-8000-000000000003") return [{ roleId: roleIds.finance, unitId: null }];
  if (userId === "10000000-0000-4000-8000-000000000002")
    return [{ roleId: roleIds.unit_manager, unitId: session.activeUnitId }];
  return [];
}
