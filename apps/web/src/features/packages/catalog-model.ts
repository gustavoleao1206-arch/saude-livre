import {
  centsToMoney,
  moneyToCents,
  PACKAGE_AGE_MAX_MONTHS,
  type PackageOfferBook,
  type SessionUnit,
  type VaccinePackage,
} from "@sl/contracts";
import { currency, percentLabel } from "./plan-model";

export type CatalogFilters = {
  q: string;
  status: "active" | "inactive" | "";
  age: string;
  unit: string;
  readiness: "ready" | "today" | "pending" | "";
};
export const initialFilters: CatalogFilters = { q: "", status: "active", age: "", unit: "", readiness: "" };
export const maxCompare = 3;
export const pageSize = 12;
export const searchKey = (value: string) =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim();

export function priceDifference(loose: string | null, price: string | null) {
  if (loose === null || price === null) return null;
  const base = moneyToCents(loose);
  const delta = base - moneyToCents(price);
  if (delta === 0n) return "Mesmo valor dos avulsos";
  if (delta < 0n) return `${currency(-delta)} acima dos avulsos`;
  const percentage = (delta * 10000n + base / 2n) / base;
  return `Economia de ${currency(delta)} (${percentLabel(percentage)})`;
}
export const validity = (months: number | null) =>
  months === null ? "Sem prazo" : `${months} ${months === 1 ? "mês" : "meses"}`;
export function quantity(vaccines: number, doses: number) {
  return `${vaccines} ${vaccines === 1 ? "vacina" : "vacinas"} · ${doses} ${doses === 1 ? "dose" : "doses"}`;
}

export function catalogueOf(
  packages: VaccinePackage[],
  book: PackageOfferBook | undefined,
  unit: SessionUnit,
  units: SessionUnit[],
) {
  if (book && book.unitId !== unit.id) throw new Error("Os preços correspondem a outra unidade.");
  const byPackage = new Map(book?.packages.map((p) => [p.id, p]));
  const byVaccine = new Map(book?.vaccines.map((v) => [v.id, v]));
  const authorized = units.filter(
    (u) =>
      u.id !== unit.id &&
      (book?.intercompany || (!!unit.legalEntityCnpj && unit.legalEntityCnpj === u.legalEntityCnpj)),
  );
  return packages.map((p) => {
    const offer = byPackage.get(p.id);
    const otherUnits = authorized
      .filter((u) => p.current.units.some((extra) => extra.id === u.id))
      .map(({ id, name }) => ({ id, name }));
    const items = p.current.items.map((i) => {
      const v = byVaccine.get(i.vaccineId);
      return {
        id: i.vaccineId,
        name: i.vaccineName,
        doses: i.doses,
        available: v?.available ?? null,
        price: v?.price ?? null,
        eligible: !!(i.cardGroup && v),
      };
    });
    const missingVaccine = items.find((i) => !i.eligible);
    const missingPrice = items.find((i) => i.price === null);
    const loose = missingPrice
      ? null
      : centsToMoney(items.reduce((total, i) => total + BigInt(i.doses) * moneyToCents(i.price!), 0n));
    const price = offer?.price ?? null;
    const reasons: string[] = [];
    if (p.status !== "active") reasons.push("Modelo inativo");
    if (!book) reasons.push("Condições da venda indisponíveis");
    else {
      if (!book.termId) reasons.push("Termo sem publicação");
      if (missingVaccine) reasons.push(`Revise o cadastro de ${missingVaccine.name}`);
      if (price === null) reasons.push("Falta o preço do pacote");
      if (missingPrice && missingPrice.eligible) reasons.push(`Falta o preço avulso de ${missingPrice.name}`);
    }
    const ready = reasons.length === 0;
    const uncovered = items.filter((i) => i.available === null || i.available < 1);
    const today = ready && uncovered.length === 0;
    const version = p.current.id;
    const href =
      ready && book?.termId && price !== null
        ? "/vendas/nova?" +
          new URLSearchParams({
            pacote: p.id,
            unidade: unit.id,
            versao: version,
            termo: book.termId,
            preco: price,
            ...(offer?.validFrom ? { vigencia: offer.validFrom } : {}),
          }).toString()
        : null;
    return {
      p,
      items,
      loose,
      price,
      difference: priceDifference(loose, price),
      priceSource: offer?.source,
      validFrom: offer?.validFrom,
      otherUnits,
      ready,
      today,
      uncovered,
      href,
      reasons,
      search: searchKey([p.name, ...items.map((i) => i.name)].join(" ")),
    };
  });
}
export type CatalogRow = ReturnType<typeof catalogueOf>[number];

export function validAge(value: string) {
  return value === "" || (/^\d{1,4}$/.test(value) && Number(value) <= PACKAGE_AGE_MAX_MONTHS);
}
export function filterCatalog(rows: CatalogRow[], filters: CatalogFilters, unitId: string) {
  const { q, age, status, unit, readiness } = filters;
  const query = searchKey(q);
  const words = query.split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const p = row.p;
    if (status && p.status !== status) return false;
    if (age !== "" && (Number(age) < (p.ageFromMonths ?? 0) || Number(age) > (p.ageToMonths ?? PACKAGE_AGE_MAX_MONTHS)))
      return false;
    if (unit && unit !== unitId && !row.otherUnits.some((u) => u.id === unit)) return false;
    if (readiness === "today" && !row.today) return false;
    if (readiness === "ready" && !row.ready) return false;
    if (readiness === "pending" && row.ready) return false;
    // Um número do nome comercial não deve bater em uma sequência aleatória do UUID.
    return (query.length >= 4 && p.id.includes(query)) || words.every((word) => row.search.includes(word));
  });
}

export type PublicProposal = {
  name: string;
  unitName: string;
  clinic: string;
  version: number;
  listed: string;
  price: string;
  difference: string;
  validUntil: string;
  usage: string;
  age: string;
  units: string[];
  count: number;
  items: { name: string; doses: number }[];
};

// Esta projeção é deliberadamente explícita. O impresso não recebe o cadastro, observações, estoque ou custos.
export function proposalOf(
  row: CatalogRow,
  clinic: string,
  unitName: string,
  age: string,
  validUntil: string,
): PublicProposal | null {
  if (!row.ready || row.price === null || row.loose === null || row.difference === null) return null;
  return {
    name: row.p.name,
    clinic,
    unitName,
    version: row.p.current.number,
    listed: row.loose,
    price: row.price,
    difference: row.difference,
    validUntil,
    usage: validity(row.p.current.usageMonths),
    age,
    units: [unitName, ...row.otherUnits.map((u) => u.name)],
    count: row.p.current.totalDoses,
    items: row.items.map(({ name, doses }) => ({ name, doses })),
  };
}
