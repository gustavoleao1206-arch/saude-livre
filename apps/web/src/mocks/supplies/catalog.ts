import * as C from "@sl/contracts";
import type { CatalogData } from "@/features/catalog/data";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import { logCatalog } from "./catalog-workspace";
import {
  assertChanges,
  authorize,
  fail,
  getSuppliesStore,
  matches,
  matchesCatalogName,
  matchesDigits,
  now,
  paginate,
  parse,
  touch,
  version,
} from "./store";
export function createCatalogMock(session: C.SessionContext): CatalogData {
  const db = getSuppliesStore(session);
  const read = () => authorize(session, "stock.read");
  const manage = async () => {
    await read();
    await authorize(session, "stock.catalog.manage", true);
  };
  const vaccine = (id: string) => db.vaccines.find((v) => v.id === id) ?? fail("resource.not_found");
  const product = (id: string) => db.products.find((p) => p.id === id) ?? fail("resource.not_found");
  /** (ADR-0060) O histórico da ficha, como a auditoria da API. */
  const log = (
    action: C.AuditAction,
    row: C.Vaccine | C.VaccineProduct,
    after: object = {},
    before?: Record<string, unknown>,
  ) =>
    logCatalog(session, "vaccineId" in row ? row.vaccineId : row.id, {
      action,
      entityType: "vaccineId" in row ? "vaccine_product" : "vaccine",
      entityLabel: "vaccineId" in row ? row.tradeName : row.name,
      changes: Object.entries(after)
        .filter(([key, value]) => key !== "version" && value !== undefined && (!before || before[key] !== value))
        .map(([field, value]) => ({
          field,
          before: (before?.[field] ?? null) as C.CatalogHistoryEntry["changes"][number]["before"],
          after: value as C.CatalogHistoryEntry["changes"][number]["after"],
        })),
    });
  const viewVaccine = (v: C.Vaccine) =>
    C.VaccineSchema.parse({
      ...v,
      productCount: db.products.filter((p) => p.vaccineId === v.id && p.status === "active").length,
    });
  const viewProduct = (p: C.VaccineProduct) =>
    C.VaccineProductSchema.parse({ ...p, vaccineName: vaccine(p.vaccineId).name });
  const uniqueName = (name: string, id?: string) => {
    if (db.vaccines.some((v) => v.id !== id && C.normalizeCatalogName(v.name) === C.normalizeCatalogName(name)))
      fail("catalog.name_duplicate", "name");
  };
  const uniqueGtin = (gtin: string | null, id?: string) => {
    if (gtin && db.products.some((p) => p.id !== id && p.gtin === gtin)) fail("catalog.gtin_duplicate", "gtin");
  };
  const activeVaccine = (id: string) => {
    if (vaccine(id).status !== "active") fail("catalog.product_inactive", "vaccineId");
  };
  async function vaccineStatus(id: string, input: C.VersionedRequest, status: C.ActiveStatus) {
    await manage();
    const row = vaccine(id);
    version(row, input);
    if (row.status === status) return viewVaccine(row);
    row.status = status;
    touch(row);
    log(status === "active" ? "vaccine.reactivated" : "vaccine.deactivated", row);
    return viewVaccine(row);
  }
  async function productStatus(id: string, input: C.VersionedRequest, status: C.ActiveStatus) {
    await manage();
    const row = product(id);
    version(row, input);
    if (row.status === status) return viewProduct(row);
    if (status === "active") activeVaccine(row.vaccineId);
    row.status = status;
    touch(row);
    log(status === "active" ? "vaccine_product.reactivated" : "vaccine_product.deactivated", row);
    return viewProduct(row);
  }
  const consumable = (id: string) => db.consumables.find((c) => c.id === id) ?? fail("resource.not_found");
  const viewConsumable = (c: C.Consumable) => C.ConsumableSchema.parse({ ...c });
  const uniqueConsumable = (data: { name?: string; gtin?: string | null }, id?: string) => {
    const others = db.consumables.filter((c) => c.id !== id);
    if (data.name && others.some((c) => C.normalizeCatalogName(c.name) === C.normalizeCatalogName(data.name!)))
      fail("consumable.name_duplicate", "name");
    if (data.gtin && others.some((c) => C.gtin14(c.gtin) === C.gtin14(data.gtin!)))
      fail("consumable.gtin_duplicate", "gtin");
  };
  async function consumableStatus(id: string, input: C.VersionedRequest, status: C.ActiveStatus) {
    await manage();
    const row = consumable(id);
    version(row, input);
    if (row.status !== status) {
      row.status = status;
      row.version++;
    }
    return viewConsumable(row);
  }
  /** Só pelo GTIN: a ligação pelo recebimento fica nos testes da API. */
  function noteHint(itemGtin: string | null) {
    const gtin = C.gtin14(itemGtin);
    const [found] = getNfeStore(session)
      .notes.flatMap(({ note }) => note.items.map((item) => ({ note, item })))
      .filter(({ item }) => gtin !== null && item.ncm && C.gtin14(item.gtin) === gtin)
      .sort((a, b) => b.note.issuedOn.localeCompare(a.note.issuedOn));
    return C.ItemNoteHintSchema.parse({
      hint: found
        ? {
            noteNumber: found.note.number,
            issuedOn: found.note.issuedOn,
            issuerName: found.note.issuer.name,
            ncm: found.item.ncm,
            cest: found.item.cest,
            taxClassCode: found.item.ibsCbs?.classCode ?? null,
          }
        : null,
    });
  }
  return {
    async listVaccines(input) {
      await read();
      const q = parse(C.VaccineListQuerySchema, input);
      return paginate(
        db.vaccines
          .filter(
            (v) =>
              (!q.status || v.status === q.status) && (matchesCatalogName(q.q, v.name) || matches(q.q, v.abbreviation)),
          )
          .map(viewVaccine)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
        q,
      );
    },
    async getVaccine(id) {
      await read();
      return viewVaccine(vaccine(id));
    },
    async createVaccine(input) {
      await manage();
      const data = parse(C.VaccineCreateRequestSchema, input);
      uniqueName(data.name);
      const row = C.VaccineSchema.parse({
        ...data,
        sipniCode: data.sipniCode ?? null,
        id: crypto.randomUUID(),
        status: "active",
        productCount: 0,
        version: 1,
        createdAt: now(),
        updatedAt: now(),
      });
      db.vaccines.push(row);
      log("vaccine.created", row, data);
      return viewVaccine(row);
    },
    async updateVaccine(id, input) {
      await manage();
      const data = parse(C.VaccineUpdateRequestSchema, input);
      const row = vaccine(id);
      version(row, data);
      assertChanges(row, data);
      if (data.name) uniqueName(data.name, id);
      const before = { ...row };
      Object.assign(row, data);
      touch(row);
      log("vaccine.updated", row, data, before);
      return viewVaccine(row);
    },
    deactivateVaccine: (id, input) => vaccineStatus(id, input, "inactive"),
    reactivateVaccine: (id, input) => vaccineStatus(id, input, "active"),
    async listProducts(input) {
      await read();
      const q = parse(C.VaccineProductListQuerySchema, input);
      return paginate(
        db.products
          .filter(
            (p) =>
              (!q.status || p.status === q.status) &&
              (!q.vaccineId || p.vaccineId === q.vaccineId) &&
              (matches(q.q, p.tradeName, p.manufacturer) || matchesDigits(q.q, p.gtin, p.anvisaRegistration)),
          )
          .map(viewProduct)
          .sort((a, b) => a.tradeName.localeCompare(b.tradeName) || a.id.localeCompare(b.id)),
        q,
      );
    },
    async getProduct(id) {
      await read();
      return viewProduct(product(id));
    },
    async productNoteHint(id) {
      await manage();
      return noteHint(product(id).gtin);
    },
    async createProduct(input) {
      await manage();
      const data = parse(C.VaccineProductCreateRequestSchema, input);
      activeVaccine(data.vaccineId);
      uniqueGtin(data.gtin);
      const row = C.VaccineProductSchema.parse({
        ...data,
        sipniCode: data.sipniCode ?? null,
        id: crypto.randomUUID(),
        vaccineName: vaccine(data.vaccineId).name,
        rndsManufacturerCode: data.rndsManufacturerCode ?? null,
        locked: false,
        status: "active",
        version: 1,
        createdAt: now(),
        updatedAt: now(),
      });
      db.products.push(row);
      log("vaccine_product.created", row, data);
      return viewProduct(row);
    },
    async updateProduct(id, input) {
      await manage();
      const data = parse(C.VaccineProductUpdateRequestSchema, input);
      const row = product(id);
      version(row, data);
      assertChanges(row, data);
      for (const field of C.VACCINE_PRODUCT_LOCKED_FIELDS)
        if (row.locked && data[field] !== undefined && data[field] !== row[field])
          fail("catalog.locked_after_use", field);
      const merged = parse(C.VaccineProductCreateRequestSchema, { ...row, ...data });
      uniqueGtin(merged.gtin, id);
      const before = { ...row };
      Object.assign(row, merged);
      touch(row);
      log("vaccine_product.updated", row, data, before);
      return viewProduct(row);
    },
    deactivateProduct: (id, input) => productStatus(id, input, "inactive"),
    reactivateProduct: (id, input) => productStatus(id, input, "active"),
    async listConsumables(input) {
      await read();
      const q = parse(C.ConsumableListQuerySchema, input);
      return paginate(
        db.consumables
          .filter(
            (c) =>
              (!q.status || c.status === q.status) &&
              (!q.category || c.category === q.category) &&
              (matchesCatalogName(q.q, c.name) || matchesDigits(q.q, c.gtin)),
          )
          .map(viewConsumable)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
        q,
      );
    },
    async getConsumable(id) {
      await read();
      return viewConsumable(consumable(id));
    },
    async consumableNoteHint(id) {
      await manage();
      return noteHint(consumable(id).gtin);
    },
    async createConsumable(input) {
      await manage();
      const data = parse(C.ConsumableCreateRequestSchema, input);
      uniqueConsumable(data);
      const row = C.ConsumableSchema.parse({
        ...data,
        id: crypto.randomUUID(),
        status: "active",
        locked: false,
        version: 1,
      });
      db.consumables.push(row);
      return viewConsumable(row);
    },
    async updateConsumable(id, input) {
      await manage();
      const data = parse(C.ConsumableUpdateRequestSchema, input);
      const row = consumable(id);
      version(row, data);
      assertChanges(row, data);
      if (row.locked && data.unit !== undefined && data.unit !== row.unit) fail("consumable.unit_locked", "unit");
      uniqueConsumable(data, id);
      Object.assign(row, data, { version: row.version + 1 });
      return viewConsumable(row);
    },
    deactivateConsumable: (id, input) => consumableStatus(id, input, "inactive"),
    reactivateConsumable: (id, input) => consumableStatus(id, input, "active"),
  };
}
