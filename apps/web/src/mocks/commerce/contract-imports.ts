import * as C from "@sl/contracts";
import type { CompaniesData } from "@/features/companies/data";
import { contractView, emptyAddress } from "./companies";
import { contractDefaults, currentTable, priceItemRows, storedTerms, type StoredAmendment } from "./contract-terms";
import {
  atomic,
  authorize,
  cents,
  clone,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  money,
  now,
  page,
  parse,
  stamp,
  version,
  type CommerceStore,
} from "./store";
import { getSuppliesStore } from "@/mocks/supplies/store";

/*
 * A importação de contrato da API fictícia (só testes e demonstração): o conteúdo do arquivo não é lido. O nome dele escolhe
 * um exemplo sintético pronto: "aditivo", "tabela", "escaneado", "senha", "aurora" (empresa já cadastrada) ou o contrato novo.
 */

interface Found {
  value: string;
  page: number;
  quote: string;
  /** A altura do trecho na página, de 0 a 1. */
  y: number;
  issue?: string;
  printed?: string;
  blocking?: boolean;
}
type Reading = Partial<Record<C.ImportFieldKey, Found | Found[]>>;
interface PriceRead {
  text: string;
  kind: C.ContractPriceKind;
  itemId: string | null;
  candidates: C.ImportPriceCandidate[];
  quantity: number;
  price: string;
  page: number;
  y: number;
}
export interface StoredImport {
  id: string;
  kind: C.ContractImportKind;
  status: C.ContractImportStatus;
  version: number;
  documents: { document: C.ContractDocument; readyAt: number; key: string }[];
  created: C.PersonStamp;
  updatedAt: string;
  contractId: string | null;
  linkConfirmed: boolean;
  clientCnpj: string | null;
  fields: Partial<Record<C.ImportFieldKey, string | null>>;
  prices: Record<string, C.ImportPriceRowInput>;
  result: C.ContractImport["result"];
}

export const contractImportMock = { readingMs: 300 };
/** Os arquivos ficam fora do banco fictício, que é copiado a cada operação. */
const files = new Map<string, Blob>();

export const EXAMPLE_CLIENT = { cnpj: "91734526000150", name: "Convênio Modelo Fictício Ltda." };
const names = (doc: C.ContractDocument) => doc.fileName.toLowerCase();
const PROBLEMS: readonly (readonly [RegExp, C.ContractDocumentProblem])[] = [
  [/senha/, "password"],
  [/defeito/, "damaged"],
  [/escaneado/, "ocr_disabled"],
];

function readingOf(
  db: CommerceStore,
  s: C.SessionContext,
  item: StoredImport,
): { doc: C.ContractDocument; read: Reading }[] {
  const year = Number(day(s).slice(0, 4)) + 1;
  return item.documents.map(({ document: doc }) => {
    if (doc.status !== "read" || doc.problem) return { doc, read: {} };
    if (doc.kind === "price_table" || doc.kind === "other") return { doc, read: {} };
    if (item.kind === "amendment") {
      // O exemplo vale de hoje ou, no contrato que ainda não começou, do primeiro dia dele.
      const contract = db.contracts.find((c) => c.id === item.contractId);
      const effectiveOn = contract && contract.startsOn > day(s) ? contract.startsOn : day(s);
      return {
        doc,
        read: {
          amendmentNumber: { value: "1", page: 1, quote: "PRIMEIRO TERMO ADITIVO", y: 0.1 },
          signedOn: { value: day(s), page: 1, quote: "Assinado nesta data", y: 0.8 },
          effectiveOn: { value: effectiveOn, page: 1, quote: "passa a valer na data da assinatura", y: 0.4 },
        },
      };
    }
    const known = /aurora/.test(names(doc)) ? db.companies[0] : undefined;
    const read: Reading = {
      cnpj: { value: known?.cnpj ?? EXAMPLE_CLIENT.cnpj, page: 1, quote: "CONTRATANTE, inscrita no CNPJ", y: 0.16 },
      corporateName: {
        value: known ? "Aurora Serviços Exemplo S.A." : EXAMPLE_CLIENT.name,
        page: 1,
        quote: "CONTRATANTE: empresa fictícia deste exemplo",
        y: 0.14,
      },
      city: { value: "Maceió", page: 1, quote: "com sede em Maceió/AL", y: 0.18 },
      uf: { value: "AL", page: 1, quote: "com sede em Maceió/AL", y: 0.18 },
      representativeName: { value: "Rita Exemplo", page: 1, quote: "representada por Rita Exemplo", y: 0.2 },
      externalNumber: { value: `EX-${year}`, page: 1, quote: `CONTRATO Nº EX-${year}`, y: 0.08 },
      kind: { value: "agreement", page: 1, quote: "CONTRATO DE CONVÊNIO", y: 0.06 },
      startsOn: { value: `${year}-01-01`, page: 2, quote: `vigência de 01/01/${year}`, y: 0.3 },
      endsOn: { value: `${year}-12-31`, page: 2, quote: `até 31/12/${year}`, y: 0.32 },
      payer: { value: "beneficiary", page: 2, quote: "pago pelo beneficiário no ato", y: 0.44 },
      eligibility: { value: "Apresentar o crachá", page: 2, quote: "mediante apresentação do crachá", y: 0.46 },
      installments: { value: "3", page: 2, quote: "em até 3 parcelas", y: 0.5 },
      lateFinePercent: [
        { value: "2.00", page: 2, quote: "multa de 2%", y: 0.56 },
        { value: "5.00", page: 2, quote: "multa moratória de 5%", y: 0.72 },
      ],
      renewal: { value: "amendment", page: 2, quote: "renovação somente por termo aditivo", y: 0.62 },
      renewalNoticeDays: { value: "30", page: 2, quote: "com 30 (trinta) dias de antecedência", y: 0.64 },
    };
    return { doc, read };
  });
}
function pricesOf(db: CommerceStore, s: C.SessionContext, item: StoredImport) {
  const [first, second] = getSuppliesStore(s).vaccines.filter((v) => v.status === "active");
  const pack = db.packages.find((p) => p.status === "active");
  const candidate = (v: { id: string; name: string }, itemKind: C.ContractPriceKind) => ({
    itemKind,
    itemId: v.id,
    name: v.name,
  });
  return item.documents.flatMap(({ document: doc }): { doc: C.ContractDocument; row: PriceRead; index: number }[] => {
    if (doc.status !== "read" || doc.problem) return [];
    const rows: PriceRead[] = [];
    const push = (row: Partial<PriceRead> & Pick<PriceRead, "text" | "price">) =>
      rows.push({
        kind: "vaccine",
        itemId: null,
        candidates: [],
        quantity: 1,
        page: 3,
        y: 0.2 + rows.length * 0.05,
        ...row,
      });
    if (item.kind === "amendment") {
      if (pack) push({ text: pack.name, kind: "package", itemId: pack.id, quantity: doses(pack), price: "650.00" });
      else if (first) push({ text: first.name, itemId: first.id, price: "240.00" });
    } else if (doc.kind !== "other") {
      if (first) push({ text: `${first.name} (dose avulsa)`, itemId: first.id, price: "250.00" });
      if (pack) push({ text: pack.name, kind: "package", itemId: pack.id, quantity: doses(pack), price: "690.00" });
      if (first && second)
        push({
          text: "Vacina sem indicação de tipo",
          candidates: [candidate(first, "vaccine"), candidate(second, "vaccine")],
          price: "180.00",
        });
    }
    return rows.map((row, index) => ({ doc, row, index }));
  });
}
const doses = (p: C.VaccinePackageDetail) => p.current.items.reduce((n, i) => n + i.doses, 0) || 1;
const source = (documentId: string, f: Pick<Found, "page" | "quote" | "y">): C.ImportSource => ({
  documentId,
  page: f.page,
  quote: f.quote,
  boxes: [{ x: 0.1, y: f.y, w: 0.62, h: 0.018 }],
});

/** Quanto o arquivo já andou: a leitura fictícia termina depois de um instante. */
function settle(item: StoredImport) {
  for (const row of item.documents) {
    const doc = row.document;
    if (doc.status !== "reading" || Date.now() < row.readyAt) continue;
    const problem = PROBLEMS.find(([name]) => name.test(names(doc)))?.[1] ?? null;
    Object.assign(doc, {
      status: problem && problem !== "ocr_disabled" ? "failed" : "read",
      pagesRead: problem ? 0 : doc.pages,
      problem,
    });
  }
  if (item.status === "reading" && item.documents.every((d) => d.document.status !== "reading")) {
    item.status = "review";
    item.version++;
  }
}

const registeredCompany = (c: C.ClientCompany): Partial<Record<C.ImportFieldKey, string | null>> => ({
  corporateName: c.corporateName,
  tradeName: c.tradeName,
  stateRegistration: c.stateRegistration,
  municipalRegistration: c.municipalRegistration,
  billingEmail: c.billingEmail,
  ...c.address,
  contactName: c.contact?.name ?? null,
  contactEmail: c.contact?.email ?? null,
  contactPhone: c.contact?.phone ?? null,
});
const TERM_KEYS = [
  "endsOn",
  "unitIds",
  "payer",
  "paymentTermDays",
  "installments",
  "lateFinePercent",
  "lateInterestPercent",
  "eligibility",
  "renewal",
  "renewalNoticeDays",
  "notes",
] as const satisfies readonly C.ImportFieldKey[];
const registeredTerms = (r: C.CompanyContract): Partial<Record<C.ImportFieldKey, string | null>> => ({
  endsOn: r.endsOn,
  unitIds: r.units.map((u) => u.id).join(","),
  payer: r.terms.payer,
  paymentTermDays: String(r.paymentTermDays),
  installments: String(r.installments),
  lateFinePercent: r.lateFinePercent,
  lateInterestPercent: r.lateInterestPercent,
  eligibility: r.terms.eligibility,
  renewal: r.terms.renewal,
  renewalNoticeDays: r.terms.renewalNoticeDays === null ? null : String(r.terms.renewalNoticeDays),
  notes: r.notes,
});
const AMENDMENT_KEYS: C.ImportFieldKey[] = [
  "cnpj",
  "amendmentNumber",
  "signedOn",
  "effectiveOn",
  ...TERM_KEYS,
  "tableValidFrom",
  "tableValidTo",
];
const ONLY_AMENDMENT: C.ImportFieldKey[] = ["amendmentNumber", "effectiveOn"];

export function importView(db: CommerceStore, s: C.SessionContext, item: StoredImport): C.ContractImport {
  const read = readingOf(db, s, item);
  const contract = item.contractId ? find(db.contracts, item.contractId) : null;
  const amendment = item.kind === "amendment";
  const facts = (key: C.ImportFieldKey) =>
    read.flatMap(({ doc, read: r }) => [r[key] ?? []].flat().map((f) => ({ ...f, documentId: doc.id })));
  const cnpj =
    item.fields.cnpj ??
    item.clientCnpj ??
    contract?.company.cnpj ??
    (facts("cnpj")[0]?.value as string | undefined) ??
    null;
  const company = cnpj ? (db.companies.find((c) => c.cnpj === cnpj) ?? null) : null;
  const registered = amendment
    ? contract
      ? registeredTerms(contract)
      : {}
    : company
      ? registeredCompany(company)
      : {};
  const main = item.fields.unitId ?? s.activeUnitId!;
  const defaults: Partial<Record<C.ImportFieldKey, string | null>> = amendment
    ? { tableValidFrom: item.fields.effectiveOn ?? facts("effectiveOn")[0]?.value ?? null }
    : {
        kind: "corporate",
        unitId: main,
        unitIds: main,
        indefinite: "false",
        paymentTermDays: "30",
        installments: "1",
        lateFinePercent: "0.00",
        lateInterestPercent: "0.00",
        renewalNeedsPriceTable: "false",
        responsibleUserId: item.created.userId,
        tableValidFrom: item.fields.startsOn ?? facts("startsOn")[0]?.value ?? null,
      };
  const required: Partial<Record<C.ImportFieldKey, string>> = amendment
    ? { effectiveOn: "Informe a partir de quando o aditivo vale." }
    : {
        cnpj: "Não achei o CNPJ da empresa. Informe o número.",
        corporateName: "Informe a razão social.",
        startsOn: "Não achei o início da vigência. Informe a data.",
        endsOn: "Não achei a data do fim. Informe a data ou marque prazo indeterminado.",
        payer: "O contrato não deixa claro quem paga: a empresa, pela fatura, ou a pessoa, no caixa. Escolha.",
      };
  const conflicts: C.ContractImport["conflicts"] = [];
  const keys = amendment ? AMENDMENT_KEYS : C.IMPORT_FIELD_KEYS.filter((k) => !ONLY_AMENDMENT.includes(k));
  const fields = keys.map((key): C.ImportField => {
    const found = facts(key);
    const first = found[0];
    const now = key === "cnpj" ? (company ? cnpj : null) : (registered[key] ?? null);
    const base: C.ImportField = {
      key,
      value: null,
      origin: "missing",
      review: false,
      issue: null,
      blocking: false,
      printed: null,
      registered: now,
      extracted: found.length === 1 ? first!.value : null,
      source: first ? source(first.documentId, first) : null,
    };
    const edited = key === "cnpj" && cnpj !== first?.value ? (cnpj ?? undefined) : item.fields[key];
    if (edited !== undefined) {
      const origin =
        edited === null
          ? "missing"
          : edited === now
            ? "registered"
            : found.some((f) => f.value === edited)
              ? "document"
              : "edited";
      const lacks = edited === null && required[key] && !(key === "endsOn" && item.fields.indefinite === "true");
      return { ...base, value: edited, origin, ...(lacks && { review: true, blocking: true, issue: required[key]! }) };
    }
    if (found.length > 1) {
      conflicts.push({
        key,
        message: `O documento traz valores diferentes para “${C.importFieldInfo(key).label}”.`,
        excerpts: found.map((f) => ({ value: f.value, source: source(f.documentId, f) })),
      });
      return {
        ...base,
        review: true,
        blocking: true,
        issue: "O documento traz valores diferentes. Escolha o que vale.",
      };
    }
    if (first) {
      if (now !== null && first.value !== now && !amendment)
        return {
          ...base,
          value: now,
          origin: "registered",
          review: true,
          issue: "O PDF traz um valor diferente do cadastro. Escolha qual fica.",
        };
      return { ...base, value: first.value, origin: first.value === now ? "registered" : "document" };
    }
    if (now !== null) return { ...base, value: now, origin: "registered" };
    if (defaults[key] !== undefined && defaults[key] !== null)
      return { ...base, value: defaults[key]!, origin: "system" };
    const lacks = required[key] && !(key === "endsOn" && item.fields.indefinite === "true");
    return lacks ? { ...base, review: true, blocking: true, issue: required[key]! } : base;
  });
  const value = (key: C.ImportFieldKey) => fields.find((f) => f.key === key)?.value ?? null;

  const current = contract ? (currentTable(contract, day(s, contract.unitId))?.items ?? []) : [];
  const prices = priceRows(db, s, item, current, (value("unitIds") ?? "").split(","));
  if (contract) {
    const effectiveOn = value("effectiveOn");
    const tableFrom = prices.some((p) => p.change !== "same") ? (value("tableValidFrom") ?? effectiveOn) : null;
    const problem = effectiveOn && dateProblem(contract, effectiveOn, tableFrom);
    const field = problem && fields.find((f) => f.key === problem.key);
    if (field) Object.assign(field, { review: true, blocking: true, issue: problem.message });
  }
  const missingAnnexes: C.ContractImport["missingAnnexes"] = read.flatMap(({ doc, read: r }) =>
    !amendment && Object.keys(r).length && !item.documents.some((d) => d.document.kind === "other")
      ? [
          {
            label: "Anexo II",
            prices: false,
            source: source(doc.id, { page: 2, quote: "conforme o Anexo II deste instrumento", y: 0.86 }),
          },
        ]
      : [],
  );
  const blockers: C.ContractImport["blockers"] = [];
  if (item.status === "reading")
    blockers.push({ target: "reading", message: "A leitura dos documentos ainda não terminou." });
  if (amendment && !contract) blockers.push({ target: "link", message: "Escolha o contrato que este aditivo muda." });
  else if (amendment && !item.linkConfirmed)
    blockers.push({ target: "link", message: `Confirme que o aditivo é do contrato nº ${contract!.number}.` });
  for (const f of fields)
    if (f.blocking)
      blockers.push({
        target: `field:${f.key}`,
        message: `${C.importFieldInfo(f.key).label}: ${f.issue ?? "confira"}`,
      });
  for (const p of prices)
    if (p.blocking && !p.removed)
      blockers.push({ target: `price:${p.id}`, message: `${p.itemName ?? p.description ?? "Item"}: ${p.issue}` });
  const changes = (list: readonly C.ImportFieldKey[]) =>
    list
      .filter((key) => value(key) !== (registered[key] ?? null))
      .map((key) => ({ key, before: registered[key] ?? null, after: value(key) }));
  const companyChanges =
    !amendment && company ? changes(Object.keys(registeredCompany(company)) as C.ImportFieldKey[]) : [];
  const termChanges = amendment && contract ? changes(TERM_KEYS) : [];
  const count = (change: C.ContractPriceChangeKind) =>
    prices.filter((p) => p.change === change && (change === "removed" || !p.removed)).length;
  if (amendment && contract && !blockers.length && !termChanges.length && !prices.some((p) => p.change !== "same"))
    blockers.push({
      target: "changes",
      message: "O aditivo ainda não muda nada no contrato. Confira os campos e os preços.",
    });
  return parse(C.ContractImportSchema, {
    ...listItem(db, item),
    title: contract?.company.corporateName ?? value("corporateName") ?? listItem(db, item).title,
    version: item.version,
    parties: amendment
      ? []
      : read.flatMap(({ doc, read: r }) =>
          r.cnpj
            ? [
                {
                  cnpj: s.units[0]?.legalEntityCnpj ?? null,
                  name: "Clínica de demonstração",
                  role: "provider",
                  roleText: "CONTRATADA",
                  ours: true,
                  source: source(doc.id, { page: 1, quote: "CONTRATADA: clínica de demonstração", y: 0.11 }),
                },
                {
                  cnpj: [r.cnpj].flat()[0]!.value,
                  name: [r.corporateName!].flat()[0]!.value,
                  role: "client",
                  roleText: "CONTRATANTE",
                  ours: false,
                  source: source(doc.id, { page: 1, quote: "CONTRATANTE, inscrita no CNPJ", y: 0.16 }),
                },
              ]
            : [],
        ),
    company:
      company && !amendment
        ? {
            id: company.id,
            cnpj: company.cnpj,
            corporateName: company.corporateName,
            tradeName: company.tradeName,
            active: company.status === "active",
          }
        : null,
    contract: contract && {
      id: contract.id,
      number: contract.number,
      companyName: contract.company.corporateName,
      startsOn: contract.startsOn,
      endsOn: contract.endsOn,
    },
    linkConfirmed: item.linkConfirmed,
    related: [],
    fields,
    prices,
    conflicts,
    missingAnnexes,
    summary: {
      filled: fields.filter((f) => f.value !== null && f.origin !== "system").length,
      toReview: fields.filter((f) => f.review).length + prices.filter((p) => p.review && !p.removed).length,
      missingAnnexes: missingAnnexes.length,
    },
    plan: {
      company: amendment ? "none" : !company ? "create" : companyChanges.length ? "update" : "link",
      companyChanges,
      contract: amendment ? "amend" : "create",
      termChanges,
      prices: { added: count("added"), changed: count("changed"), removed: count("removed"), same: count("same") },
    },
    blockers,
    result: item.result,
  });
}

/** O aditivo não começa antes do contrato, do último aditivo nem da última tabela que já foram aprovados. */
function dateProblem(r: C.CompanyContract, effectiveOn: string, tableFrom: string | null) {
  const br = (value: string) => value.split("-").reverse().join("/");
  const last = (days: string[]) => days.sort().at(-1);
  if (effectiveOn < r.startsOn)
    return {
      key: "effectiveOn",
      message: `O aditivo não pode valer antes do início do contrato (${br(r.startsOn)}).`,
    } as const;
  const amended = last(r.amendments.filter((a) => a.status === "approved").map((a) => a.effectiveOn));
  if (amended && effectiveOn < amended)
    return {
      key: "effectiveOn",
      message: `Já existe um aditivo aprovado que vale a partir de ${br(amended)}. Este só pode valer dessa data em diante.`,
    } as const;
  const table = last(r.priceTables.filter((t) => t.status === "approved").map((t) => t.validFrom));
  if (tableFrom && table && tableFrom < table)
    return {
      key: "tableValidFrom",
      message: `Já existe uma tabela de preços aprovada que vale a partir de ${br(table)}. A nova só pode valer dessa data em diante.`,
    } as const;
  return null;
}

function priceRows(
  db: CommerceStore,
  s: C.SessionContext,
  item: StoredImport,
  current: readonly C.ContractPriceItem[],
  served: readonly string[],
): C.ImportPriceRow[] {
  const known = (kind: C.ContractPriceKind | null, itemId: string | null) => {
    if (!kind || !itemId) return null;
    const list: { id: string; name: string }[] =
      kind === "package" ? db.packages : kind === "service" ? db.services : getSuppliesStore(s).vaccines;
    return list.find((r) => r.id === itemId)?.name ?? null;
  };
  const used = new Set<string>();
  const row = (
    key: string,
    read: { doc: C.ContractDocument; row: PriceRead } | null,
    line: C.ContractPriceItem | null,
  ): C.ImportPriceRow => {
    const fix = item.prices[key];
    const kind = fix ? fix.itemKind : (line?.itemKind ?? read?.row.kind ?? null);
    const itemId = fix ? fix.itemId : (line?.itemId ?? read?.row.itemId ?? null);
    const itemName = known(kind, itemId);
    const price = fix ? fix.price : (line?.price ?? read?.row.price ?? null);
    const quantity = fix ? fix.quantity : (line?.quantity ?? read?.row.quantity ?? 1);
    const unitId = fix ? fix.unitId : (line?.unitId ?? null);
    const pack = kind === "package" ? db.packages.find((p) => p.id === itemId) : undefined;
    const removed = !!fix?.removed;
    const matched =
      line ?? (kind && itemId ? (current.find((c) => c.itemKind === kind && c.itemId === itemId) ?? null) : null);
    if (matched && !removed) used.add(C.contractPriceKey(matched));
    const issue = removed
      ? null
      : !itemName
        ? read?.row.candidates.length
          ? `“${read.row.text}” pode ser mais de um item do catálogo. Escolha.`
          : "Escolha o item."
        : pack && !line && quantity !== doses(pack)
          ? `O pacote do cadastro tem ${doses(pack)} dose(s), e a tabela fala em ${quantity}.`
          : kind !== "package" && quantity !== 1
            ? `Este preço é de ${quantity} doses juntas. Escolha um pacote ou informe o preço de uma dose.`
            : price === null
              ? "Informe o preço."
              : unitId && !line && !served.includes(unitId)
                ? "O contrato não atende esta unidade."
                : null;
    return {
      id: key,
      itemKind: kind,
      itemId: itemName ? itemId : null,
      itemName,
      candidates: fix ? [] : (read?.row.candidates ?? []),
      description: fix ? fix.description : (read?.row.text ?? line?.description ?? null),
      unitId,
      quantity,
      price,
      listPrice: fix ? fix.listPrice : (line?.listPrice ?? null),
      discountPercent: null,
      paymentMethod: null,
      currentPrice: matched?.price ?? null,
      difference: matched && price && !removed ? money(cents(price) - cents(matched.price)) : null,
      change: removed && line ? "removed" : !matched ? "added" : matched.price === price ? "same" : "changed",
      origin:
        fix && (!read || fix.price !== read.row.price || fix.itemId !== read.row.itemId)
          ? "edited"
          : read
            ? "document"
            : line
              ? "registered"
              : "missing",
      review: issue !== null,
      issue,
      blocking: issue !== null,
      removed,
      source: read
        ? source(read.doc.id, { ...read.row, quote: `${read.row.text} R$ ${read.row.price.replace(".", ",")}` })
        : null,
    };
  };
  const out = pricesOf(db, s, item).map((r) => row(`${r.doc.id}:${r.index}`, r, null));
  for (const key of Object.keys(item.prices)) if (key.startsWith("new:")) out.push(row(key, null, null));
  for (const line of current)
    if (!used.has(C.contractPriceKey(line))) out.push(row(`current:${C.contractPriceKey(line)}`, null, line));
  return out;
}

const listItem = (db: CommerceStore, item: StoredImport): C.ContractImportListItem => ({
  id: item.id,
  kind: item.kind,
  status: item.status,
  title: item.documents[0]?.document.fileName ?? "Contrato sem arquivo",
  contractNumber: item.result?.contractNumber ?? db.contracts.find((c) => c.id === item.contractId)?.number ?? null,
  documents: item.documents.map((d) => d.document),
  created: item.created,
  updatedAt: item.updatedAt,
});

function confirm(db: CommerceStore, s: C.SessionContext, item: StoredImport) {
  const view = importView(db, s, item);
  if (view.blockers.length)
    fail("contract_import.incomplete", undefined, view.blockers.map((b) => b.message).join(" "));
  const value = (key: C.ImportFieldKey) => view.fields.find((f) => f.key === key)?.value ?? null;
  const number = (key: C.ImportFieldKey) => (value(key) === null ? null : Number(value(key)));
  const items = priceItemRows(
    db,
    s,
    view.prices
      .filter((p) => !p.removed)
      .map((p) => ({
        itemKind: p.itemKind!,
        itemId: p.itemId!,
        unitId: p.unitId,
        quantity: p.quantity,
        price: p.price!,
        listPrice: p.listPrice,
        description: p.description,
      })),
    "prices",
  );
  const units = (value("unitIds") ?? "").split(",").flatMap((key) => {
    const u = s.units.find((x) => x.id === key);
    return u ? [{ id: u.id, name: u.name }] : [];
  });
  if (item.kind === "amendment") {
    const r = find(db.contracts, item.contractId!);
    if (r.amendments.some((a) => a.status === "pending")) fail("contract.amendment_pending");
    const amendmentId = id();
    const changed = view.prices.filter((p) => p.change !== "same");
    const stored: StoredAmendment = {
      contract: {
        endsOn: value("endsOn"),
        units,
        paymentTermDays: number("paymentTermDays")!,
        installments: number("installments")!,
        lateFinePercent: value("lateFinePercent")!,
        lateInterestPercent: value("lateInterestPercent")!,
        notes: value("notes"),
      },
      terms: {
        eligibility: value("eligibility"),
        renewal: value("renewal") as C.ContractRenewal | null,
        renewalNoticeDays: number("renewalNoticeDays"),
      },
      table: changed.length
        ? {
            sequence: Math.max(0, ...r.priceTables.map((t) => t.sequence)) + 1,
            validFrom: value("tableValidFrom")!,
            validTo: value("tableValidTo"),
            status: "draft",
            origin: "amendment",
            current: false,
            items,
            created: stamp(s),
            approved: null,
          }
        : null,
    };
    db.amendmentDrafts[amendmentId] = stored;
    const unitNames = Object.fromEntries(s.units.map((u) => [u.id, u.name]));
    r.amendments.unshift({
      id: amendmentId,
      sequence: r.amendments.length + 1,
      externalNumber: value("amendmentNumber"),
      signedOn: value("signedOn"),
      effectiveOn: value("effectiveOn")!,
      status: "pending",
      terms: view.plan.termChanges.map((t) => ({
        field: t.key,
        label: C.importFieldInfo(t.key).label,
        before: C.importFieldText(t.key, t.before, unitNames),
        after: C.importFieldText(t.key, t.after, unitNames),
      })),
      prices: changed.map((p) => ({
        change: p.change,
        itemKind: p.itemKind!,
        itemId: p.itemId!,
        itemName: p.itemName!,
        unitName: null,
        before: p.currentPrice,
        after: p.removed ? null : p.price,
      })),
      keptPrices: view.plan.prices.same,
      created: stamp(s),
      approved: null,
      rejected: null,
      canApprove: false,
    });
    r.version++;
    return { companyId: r.company.id, contractId: r.id, contractNumber: r.number, amendmentId };
  }
  let company = db.companies.find((c) => c.cnpj === value("cnpj"));
  const address = Object.fromEntries(Object.keys(emptyAddress).map((k) => [k, value(k as C.ImportFieldKey)]));
  const contact = { name: value("contactName"), email: value("contactEmail"), phone: value("contactPhone") };
  const data = {
    corporateName: value("corporateName"),
    tradeName: value("tradeName"),
    stateRegistration: value("stateRegistration"),
    municipalRegistration: value("municipalRegistration"),
    billingEmail: value("billingEmail"),
    address,
    contact: Object.values(contact).some(Boolean) ? contact : null,
  };
  if (company) Object.assign(company, data, { version: company.version + 1, updatedAt: now() });
  else {
    company = parse(C.ClientCompanySchema, {
      ...data,
      id: id(),
      cnpj: value("cnpj"),
      contactHidden: false,
      activeContracts: 0,
      status: "active",
      version: 1,
      createdAt: now(),
      updatedAt: now(),
    });
    db.companies.push(company);
  }
  const u = find(s.units, value("unitId")!);
  const r = parse(C.CompanyContractSchema, {
    ...contractDefaults(u),
    id: id(),
    number: Math.max(0, ...db.contracts.map((c) => c.number)) + 1,
    company,
    units,
    startsOn: value("startsOn"),
    endsOn: value("indefinite") === "true" ? null : value("endsOn"),
    paymentTermDays: number("paymentTermDays"),
    installments: number("installments"),
    lateFinePercent: value("lateFinePercent"),
    lateInterestPercent: value("lateInterestPercent"),
    modality: "prepaid",
    notes: value("notes"),
    terms: storedTerms(s, C.DEFAULT_CONTRACT_TERMS, {
      externalNumber: value("externalNumber"),
      kind: value("kind") as C.ContractKind,
      object: value("object"),
      signedOn: value("signedOn"),
      indefinite: value("indefinite") === "true",
      representativeName: value("representativeName"),
      payer: value("payer") as C.ContractPayer,
      receivingUnitId: value("receivingUnitId"),
      renewal: value("renewal") as C.ContractRenewal | null,
      renewalNoticeDays: number("renewalNoticeDays"),
      eligibility: value("eligibility"),
      beneficiaries: value("beneficiaries"),
      responsibleUserId: value("responsibleUserId"),
    }),
    priceTables: items.length
      ? [
          {
            sequence: 1,
            validFrom: value("tableValidFrom"),
            validTo: value("tableValidTo"),
            status: "draft",
            origin: "import",
            current: true,
            items,
            created: stamp(s),
            approved: null,
          },
        ]
      : [],
    createdAt: now(),
    updatedAt: now(),
    created: stamp(s),
  });
  db.contracts.push(r);
  return { companyId: company.id, contractId: r.id, contractNumber: r.number, amendmentId: null };
}

type ImportsData = Pick<
  CompaniesData,
  | "documentFile"
  | "uploadContract"
  | "imports"
  | "contractImport"
  | "updateImport"
  | "rereadImport"
  | "removeImportDocument"
  | "discardImport"
  | "confirmImport"
>;
export function createImportsMock(s: C.SessionContext): ImportsData {
  const db = () => getCommerceStore(s);
  const manage = () => authorize(s, "companies.manage", true);
  const get = (key: string) => {
    const item = find(db().imports, key);
    settle(item);
    return item;
  };
  /** Uma mudança na revisão: com a versão que a pessoa viu e só enquanto a importação está aberta. */
  const change = async (key: string, input: C.VersionedRequest, run: (item: StoredImport) => void) => {
    await manage();
    return atomic(db(), () => {
      const item = get(key);
      if (["confirmed", "discarded"].includes(item.status)) fail("contract_import.closed");
      version(item, input);
      run(item);
      item.version++;
      item.updatedAt = now();
      return importView(db(), s, item);
    });
  };
  return {
    async documentFile(key) {
      await manage();
      return files.get(key) ?? fail("resource.not_found");
    },
    async uploadContract(file, target = {}, onSent = () => {}) {
      await manage();
      onSent();
      if (/corrompido/i.test(file.name) || !file.size) fail("contract_import.file_invalid", "file");
      const key = `${file.name}:${file.size}`;
      return atomic(db(), () => {
        const same = db().imports.find(
          (i) => i.status !== "discarded" && i.documents.some((d) => d.key === key) && i.id !== target.importId,
        );
        const result = (item: StoredImport, documentId: string, duplicate: boolean) => ({
          importId: item.id,
          documentId,
          duplicate,
          status: item.status,
          contractId: item.result?.contractId ?? null,
          contractNumber: item.result?.contractNumber ?? null,
        });
        if (same) return result(same, same.documents.find((d) => d.key === key)!.document.id, true);
        const kind =
          target.kind ??
          (/aditivo/i.test(file.name)
            ? "amendment"
            : /tabela/i.test(file.name)
              ? "price_table"
              : target.importId
                ? "other"
                : "contract");
        let item = target.importId ? get(target.importId) : undefined;
        if (!item) {
          item = {
            id: id(),
            kind: kind === "amendment" || target.contractId ? "amendment" : "contract",
            status: "reading",
            version: 1,
            documents: [],
            created: stamp(s),
            updatedAt: now(),
            contractId: target.contractId ?? null,
            linkConfirmed: false,
            clientCnpj: null,
            fields: {},
            prices: {},
            result: null,
          };
          db().imports.unshift(item);
        }
        if (target.replaces) item.documents = item.documents.filter((d) => d.document.id !== target.replaces);
        if (item.documents.length >= C.CONTRACT_IMPORT_MAX_DOCUMENTS) fail("contract_import.too_many_files", "file");
        const document: C.ContractDocument = {
          id: id(),
          kind,
          fileName: file.name,
          sizeBytes: file.size,
          status: "reading",
          pages: 3,
          pagesRead: 1,
          pagesFromImage: 0,
          problem: null,
          amendmentId: null,
          uploaded: stamp(s),
        };
        files.set(document.id, file);
        item.documents.push({ document, key, readyAt: Date.now() + contractImportMock.readingMs });
        item.status = "reading";
        item.version++;
        return result(item, document.id, false);
      });
    },
    async imports(input) {
      await manage();
      const q = parse(C.ContractImportListQuerySchema, input);
      db().imports.forEach(settle);
      return page(
        db()
          .imports.filter((i) =>
            q.status === "open" ? ["reading", "review"].includes(i.status) : i.status === q.status,
          )
          .map((i) => {
            const view = importView(db(), s, i);
            return parse(C.ContractImportListItemSchema, view);
          }),
        q,
      );
    },
    async contractImport(key) {
      await manage();
      return clone(importView(db(), s, get(key)));
    },
    updateImport: (key, input) => {
      const v = parse(C.ContractImportUpdateRequestSchema, input);
      return change(key, v, (item) => {
        Object.assign(item.fields, v.fields);
        for (const k of v.reset ?? []) delete item.fields[k];
        for (const row of v.prices ?? []) item.prices[row.id] = row;
        for (const k of v.resetPrices ?? []) delete item.prices[k];
        if (v.kind) item.kind = v.kind;
        if (v.contractId !== undefined) item.contractId = v.contractId;
        if (v.linkConfirmed !== undefined) item.linkConfirmed = v.linkConfirmed;
        if (v.clientCnpj) item.clientCnpj = v.clientCnpj;
        for (const [documentId, kind] of Object.entries(v.documentKinds ?? {})) {
          const row = item.documents.find((d) => d.document.id === documentId);
          if (row) row.document.kind = kind;
        }
      });
    },
    rereadImport: (key, input) =>
      change(key, input, (item) => {
        for (const d of item.documents) {
          Object.assign(d.document, { status: "reading", pagesRead: 0, problem: null });
          d.readyAt = Date.now() + contractImportMock.readingMs;
        }
        item.status = "reading";
      }),
    removeImportDocument: (key, documentId, input) =>
      change(key, input, (item) => {
        item.documents = item.documents.filter((d) => d.document.id !== documentId);
      }),
    discardImport: (key, input) =>
      change(key, input, (item) => {
        item.status = "discarded";
      }),
    async confirmImport(key, input) {
      await manage();
      return atomic(db(), () => {
        const item = get(key);
        if (item.status === "confirmed") return importView(db(), s, item);
        if (item.status === "discarded") fail("contract_import.closed");
        if (item.status === "reading") fail("contract_import.still_reading");
        version(item, input);
        item.result = confirm(db(), s, item);
        item.status = "confirmed";
        item.version++;
        return importView(db(), s, item);
      });
    },
  };
}
/** Usado pelos testes que abrem a ficha logo depois da importação. */
export const importedContract = (s: C.SessionContext, contractId: string) =>
  contractView(getCommerceStore(s), s, find(getCommerceStore(s).contracts, contractId));
