import * as C from "@sl/contracts";
import type { SuppliersData } from "@/features/suppliers/data";
import {
  assertChanges,
  authorize,
  fail,
  getSuppliesStore,
  matches,
  now,
  paginate,
  parse,
  today,
  touch,
  version,
} from "./store";
export function createSuppliersMock(session: C.SessionContext): SuppliersData {
  const db = getSuppliesStore(session);
  const read = () => authorize(session, "suppliers.read");
  const manage = async () => {
    await read();
    await authorize(session, "suppliers.manage", true);
  };
  const find = (id: string) => db.suppliers.find((s) => s.id === id) ?? fail("resource.not_found");
  const view = (s: C.Supplier) =>
    C.SupplierSchema.parse({ ...s, licenseStatus: C.supplierLicenseStatus(s.licenseValidUntil, today(session)) });
  async function status(id: string, input: C.VersionedRequest, status: C.ActiveStatus) {
    await manage();
    const row = find(id);
    version(row, input);
    if (row.status === status) return view(row);
    row.status = status;
    touch(row);
    return view(row);
  }
  return {
    async list(input) {
      await read();
      const q = parse(C.SupplierListQuerySchema, input);
      return paginate(
        db.suppliers
          .map(view)
          .filter(
            (s) =>
              (!q.status || s.status === q.status) &&
              (!q.licenseStatus || s.licenseStatus === q.licenseStatus) &&
              (matches(q.q, s.corporateName, s.tradeName) ||
                (!!q.q && /^[0-9A-Z]{2,14}$/.test(C.normalizeCnpj(q.q)) && s.cnpj.includes(C.normalizeCnpj(q.q)))),
          )
          .sort((a, b) => a.corporateName.localeCompare(b.corporateName) || a.id.localeCompare(b.id))
          .map((s) => C.SupplierListItemSchema.parse(s)),
        q,
      );
    },
    async get(id) {
      await read();
      return view(find(id));
    },
    async create(input) {
      await manage();
      const data = parse(C.SupplierCreateRequestSchema, input);
      if (db.suppliers.some((s) => s.cnpj === data.cnpj)) fail("supplier.cnpj_duplicate", "cnpj");
      const row = C.SupplierSchema.parse({
        ...data,
        id: crypto.randomUUID(),
        licenseStatus: C.supplierLicenseStatus(data.licenseValidUntil, today(session)),
        status: "active",
        version: 1,
        createdAt: now(),
        updatedAt: now(),
      });
      db.suppliers.push(row);
      return view(row);
    },
    async update(id, input) {
      await manage();
      const data = parse(C.SupplierUpdateRequestSchema, input);
      const row = find(id);
      version(row, data);
      assertChanges(row, data);
      Object.assign(row, data);
      touch(row);
      return view(row);
    },
    deactivate: (id, input) => status(id, input, "inactive"),
    reactivate: (id, input) => status(id, input, "active"),
  };
}
