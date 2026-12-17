import { beforeEach, describe, expect, it } from "vitest";
import { getMockSession } from "@/mocks/session";
import {
  catalogueOf,
  filterCatalog,
  initialFilters,
  priceDifference,
  proposalOf,
  quantity,
  validAge,
  validity,
} from "@/features/packages/catalog-model";
import { previousPackageArea, rememberPackageArea } from "@/features/packages/area-memory";
import { catalogFixture, packageFixture } from "./catalog-fixture";

function setup() {
  const { units } = getMockSession();
  const unit = units[0]!;
  const p = packageFixture();
  const book = catalogFixture(unit.id, [p]);
  const row = () => catalogueOf([p], book, unit, units)[0]!;
  return { unit, units, book, row, p };
}

describe("Condições e comparação do catálogo", () => {
  it("separa modelo ativo de venda e disponibilidade na unidade", () => {
    const { book, row, p } = setup();
    const term = book.termId;
    book.termId = null;
    expect(row()).toMatchObject({ ready: false, today: false, href: null, reasons: ["Termo sem publicação"] });
    book.termId = term;
    expect(row()).toMatchObject({ ready: true, today: true });
    book.vaccines[0]!.available = 0;
    expect(row()).toMatchObject({ ready: true, today: false });
    p.status = "inactive";
    expect(row().href).toBeNull();
  });
  it("mantém escopo, composição, termo e preço no início de venda sem incluir dados internos", () => {
    const { p, book, unit, row } = setup();
    const url = new URL(row().href!, "http://localhost");
    expect(url.pathname).toBe("/vendas/nova");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      pacote: p.id,
      unidade: unit.id,
      versao: p.current.id,
      termo: book.termId,
      preco: "900.00",
      vigencia: book.packages[0]!.validFrom,
    });
  });
  it("não oferece preço de outra unidade ou de composição incompleta", () => {
    const { book, row, p, unit, units } = setup();
    expect(catalogueOf([p], undefined, unit, units)[0]?.href).toBeNull();
    book.vaccines[1]!.price = null;
    expect(row()).toMatchObject({ ready: false, loose: null, difference: null, href: null });
    book.vaccines.shift();
    expect(row().reasons.join()).toContain("Influenza");
    book.unitId = units[1]!.id;
    expect(row).toThrow("outra unidade");
  });
  it("usa centavos sem gerar economia fictícia", () => {
    const { row } = setup();
    expect(row().loose).toBe("1000.00");
    expect(row().difference).toBe("Economia de R$ 100,00 (10%)");
    expect(priceDifference("0.00", "0.00")).toBe("Mesmo valor dos avulsos");
    expect(priceDifference("3.00", "2.00")).toBe("Economia de R$ 1,00 (33,33%)");
    expect(priceDifference("0.00", "0.01")).toBe("R$ 0,01 acima dos avulsos");
    expect(priceDifference("99999999999999.00", "1.00")).toContain("99.999.999.999.998,00");
    expect(priceDifference("0.01", null)).toBeNull();
  });
  it("aplica o CNPJ completo e exceção somente às unidades adicionais explícitas", () => {
    const { p, book, row, units, unit } = setup();
    p.current.units = units.slice(1, 3).map(({ id, name }) => ({ id, name }));
    expect(row().otherUnits.map((u) => u.id)).toEqual([units[1]!.id]);
    expect(filterCatalog([row()], { ...initialFilters, unit: units[2]!.id }, unit.id)).toHaveLength(0);
    book.intercompany = true;
    expect(row().otherUnits.map((u) => u.id)).toEqual([units[1]!.id, units[2]!.id]);
    expect(filterCatalog([row()], { ...initialFilters, unit: units[2]!.id }, unit.id)).toHaveLength(1);
    expect(row().otherUnits.some((u) => u.id === units[3]!.id)).toBe(false);
  });
  it("projeta só os campos públicos, preserva preço e prazo sem trazer identidade, custo ou observações", () => {
    const { row, book } = setup();
    const proposal = proposalOf(row(), "Rede", "Unidade", "Até quatro anos", "2026-10-10");
    expect(proposal?.price).toBe("900.00");
    expect(proposal?.items).toEqual([
      { name: "Influenza", doses: 3 },
      { name: "Febre amarela", doses: 2 },
    ]);
    expect(JSON.stringify(proposal)).not.toMatch(/cost|126.0000|Administrador|intern[ao]|margem|70000000-/i);
    book.termId = null;
    expect(proposalOf(row(), "Rede", "Unidade", "Até quatro anos", "2026-10-10")).toBeNull();
  });
  it("busca por código, nome ou vacina sem acento e cruza faixa etária e situação", () => {
    const { p, row, unit } = setup();
    for (const q of ["PROTECAO FERIAS", "febre", p.id])
      expect(filterCatalog([row()], { ...initialFilters, q, age: "0" }, unit.id)).toHaveLength(1);
    p.ageFromMonths = 12;
    p.ageToMonths = null;
    expect(filterCatalog([row()], { ...initialFilters, age: "0" }, unit.id)).toHaveLength(0);
    expect(filterCatalog([row()], { ...initialFilters, age: "" }, unit.id)).toHaveLength(1);
    expect(filterCatalog([row()], { ...initialFilters, age: "12", readiness: "ready" }, unit.id)).toHaveLength(1);
    expect(filterCatalog([row()], { ...initialFilters, readiness: "pending" }, unit.id)).toHaveLength(0);
    expect(validAge("1200")).toBe(true);
    expect(validAge("1201")).toBe(false);
    expect(validAge("-1")).toBe(false);
    expect(quantity(2, 5)).toBe("2 vacinas · 5 doses");
    expect(validity(null)).toBe("Sem prazo");
    expect(validity(1)).toBe("1 mês");
  });
});

describe("Retomada segura", () => {
  beforeEach(() => sessionStorage.clear());
  it("lembra apenas áreas fixas por pessoa e unidade, respeitando perda da permissão", () => {
    const s = getMockSession();
    rememberPackageArea(s, "/pacotes/vendidos", true);
    expect(previousPackageArea(s)).toBe("/pacotes/vendidos");
    expect(previousPackageArea({ ...s, permissions: ["packages.read"] })).toBeUndefined();
    expect(previousPackageArea({ ...s, activeUnitId: s.units[1]!.id })).toBeUndefined();
    expect(previousPackageArea(getMockSession("caixa"))).toBeUndefined();
    rememberPackageArea(s, "/pacotes/extrato/segredo", true);
    expect(previousPackageArea(s)).toBe("/pacotes/vendidos");
    expect(JSON.stringify(sessionStorage)).not.toContain("segredo");
    rememberPackageArea(s, "/pacotes", false);
    expect(previousPackageArea(s)).toBeUndefined();
  });
  it("rejeita endereços externos mesmo se o armazenamento for alterado", () => {
    const s = getMockSession();
    rememberPackageArea(s, "/pacotes/termo", true);
    sessionStorage.setItem(sessionStorage.key(0)!, "https://example.test/");
    expect(previousPackageArea(s)).toBeUndefined();
  });
});
