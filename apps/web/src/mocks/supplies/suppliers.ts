import * as C from "@sl/contracts";
import type { SuppliersData } from "@/features/suppliers/data";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import {
  assertChanges,
  authorize,
  fail,
  getSuppliesStore,
  matches,
  now,
  paginate,
  parse,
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
  const view = (s: C.Supplier) => C.SupplierSchema.parse(s);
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
    async noteHint(id) {
      await manage();
      const { cnpj } = find(id);
      const [note] = getNfeStore(session)
        .notes.map((n) => n.note)
        .filter((n) => n.issuer.cnpj === cnpj)
        .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn));
      return C.SupplierNoteHintSchema.parse({
        hint: note
          ? {
              noteNumber: note.number,
              issuedOn: note.issuedOn,
              issuerName: note.issuer.name,
              uf: note.issuerState,
              stateRegistration: note.issuerStateRegistration,
              taxRegime: note.issuerTaxRegime,
            }
          : null,
      });
    },
    async create(input) {
      await manage();
      const data = parse(C.SupplierCreateRequestSchema, input);
      if (db.suppliers.some((s) => s.cnpj === data.cnpj)) fail("supplier.cnpj_duplicate", "cnpj");
      const row = C.SupplierSchema.parse({
        ...data,
        id: crypto.randomUUID(),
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
    // (0.39.0, ADR-0037) A Receita fictícia segue a simulada da API: `00…` não existe, `99…` está fora do ar.
    async lookupCnpj(input) {
      await manage();
      const { cnpj } = parse(C.SupplierCnpjLookupRequestSchema, { cnpj: input });
      const row = db.suppliers.find((s) => s.cnpj === cnpj);
      if (row) {
        const { id, corporateName, tradeName, status } = row;
        return C.SupplierCnpjLookupSchema.parse({
          cnpj,
          existing: { id, corporateName, tradeName, status },
          receita: null,
        });
      }
      if (cnpj.startsWith("00")) fail("legal_entity.receita_not_found");
      if (cnpj.startsWith("99")) fail("legal_entity.receita_unavailable");
      const tail = cnpj.slice(8, 12);
      return C.SupplierCnpjLookupSchema.parse({
        cnpj,
        existing: null,
        receita: {
          corporateName: `EMPRESA SIMULADA ${tail} LTDA`,
          tradeName: `SIMULADA ${tail}`,
          status: "ATIVA",
          city: "MACEIO",
          uf: "AL",
          source: "simulated",
        },
      });
    },
    deactivate: (id, input) => status(id, input, "inactive"),
    reactivate: (id, input) => status(id, input, "active"),
  };
}
