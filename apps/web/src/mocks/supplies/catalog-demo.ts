// Massa SINTÉTICA maior do catálogo (ADR-0060), só para os E2E e as capturas: cerca de trinta vacinas com nomes
// genéricos, laboratórios fictícios, saldos e preços inventados em duas unidades. A semente padrão não muda.
import * as C from "@sl/contracts";
import { getCommerceStore } from "@/mocks/commerce/store";
import { catalogState } from "./catalog-workspace";
import { ensureLot, getStockState, post, stamp } from "./stock-state";
import { getSuppliesStore, now, today } from "./store";

const demoId = (n: number) => `81000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** nome, sigla, via, tipo, apresentações ativas, doses na unidade da consulta, preço, nomes alternativos. */
const ROWS: [string, string | null, C.VaccineRoute, C.ImmunizerType, number, number, number | null, string[]][] = [
  ["BCG", "BCG", "intradermal", "vaccine", 1, 20, 95, []],
  ["Chikungunya", "CHIK", "intramuscular", "vaccine", 0, 0, 480, []],
  ["Dengue tetravalente", "DEN", "subcutaneous", "vaccine", 1, 42, 410, ["Qdenga"]],
  ["Dupla adulto (dT)", "dT", "intramuscular", "vaccine", 1, 0, 90, []],
  ["Febre amarela", "FA", "subcutaneous", "vaccine", 1, 30, 160, []],
  ["Febre tifoide", "FT", "intramuscular", "vaccine", 1, 4, null, []],
  ["Haemophilus influenzae tipo b", "Hib", "intramuscular", "vaccine", 1, 12, 140, []],
  ["Hepatite A", "HA", "intramuscular", "vaccine", 2, 26, 210, []],
  ["Hepatite A e B combinada", "HAHB", "intramuscular", "vaccine", 1, 9, 260, ["hepatite combinada"]],
  ["Herpes-zóster recombinante", "VZR", "intramuscular", "vaccine", 1, 14, 890, ["cobreiro"]],
  ["HPV nonavalente", "HPV9", "intramuscular", "vaccine", 1, 37, 980, ["papilomavírus"]],
  ["Influenza trivalente", "INF3", "intramuscular", "vaccine", 2, 160, 120, ["gripe", "vacina da gripe"]],
  ["Influenza alta dose", "INF-HD", "intramuscular", "vaccine", 1, 0, 250, ["gripe para idosos"]],
  ["Meningocócica ACWY", "MenACWY", "intramuscular", "vaccine", 3, 58, 390, ["meningo ACWY"]],
  ["Meningocócica B", "MenB", "intramuscular", "vaccine", 2, 33, 720, ["meningo B"]],
  ["Meningocócica C conjugada", "MenC", "intramuscular", "vaccine", 1, 0, null, ["meningo C"]],
  ["Pneumocócica conjugada 15-valente", "VPC15", "intramuscular", "vaccine", 1, 18, 330, ["pneumo 15"]],
  ["Pneumocócica conjugada 20-valente", "VPC20", "intramuscular", "vaccine", 1, 24, 450, ["pneumo 20"]],
  ["Pneumocócica 23-valente", "VPP23", "intramuscular", "vaccine", 1, 7, 190, ["pneumo 23"]],
  ["Poliomielite inativada", "VIP", "intramuscular", "vaccine", 1, 11, 130, ["pólio", "Salk"]],
  ["Raiva", "VR", "intramuscular", "vaccine", 2, 16, 170, ["antirrábica"]],
  ["Rotavírus pentavalente", "VR5", "oral", "vaccine", 1, 21, 290, []],
  ["Tríplice bacteriana acelular do adulto", "dTpa", "intramuscular", "vaccine", 2, 45, 230, []],
  ["Tríplice bacteriana acelular infantil", "DTPa", "intramuscular", "vaccine", 1, 13, 220, []],
  ["Varicela", "VZ", "subcutaneous", "vaccine", 1, 28, 200, ["catapora"]],
  ["Vírus sincicial respiratório gestante", "VSRg", "intramuscular", "vaccine", 1, 5, 1290, ["VSR"]],
  ["Anticorpo monoclonal contra o VSR", "mAb-VSR", "intramuscular", "monoclonal_antibody", 2, 6, 3200, ["VSR do bebê"]],
  ["Hexavalente acelular", "Hexa acelular", "intramuscular", "vaccine", 1, 17, 360, ["hexa"]],
];
/** A linha do cartão de algumas, para os pacotes e a comparação. As outras ficam sem linha, como um cadastro a completar. */
const GROUPS: Record<string, C.VaccineCardGroup> = {
  BCG: "bcg",
  DEN: "dengue",
  FA: "yellow_fever",
  HA: "hepatitis_a",
  VZR: "zoster",
  HPV9: "hpv",
  INF3: "influenza",
  MenACWY: "meningo_acwy",
  MenB: "meningo_b",
  VPC20: "pneumococcal",
  VPP23: "pneumo23",
  dTpa: "dtpa_adult",
  VZ: "varicella",
  "Hexa acelular": "hexa_penta",
};
/** O código oficial da tabela do SI-PNI quando a sigla é exatamente a mesma; nas outras, fica pendente. */
function officialCode(abbreviation: string | null) {
  const found = C.RNDS_IMMUNOBIOLOGICALS.filter((o) => o.abbreviation === abbreviation);
  return found.length === 1 ? found[0]!.code : null;
}

/** Acrescenta a massa uma única vez por rede sintética. Devolve o que os testes precisam para abrir um registro. */
export function seedCatalogDemo(session: C.SessionContext) {
  const db = getSuppliesStore(session);
  const prices = getCommerceStore(session).prices;
  const stock = getStockState(session);
  const ids = {
    pneumo20: demoId(18),
    meningoB: demoId(15),
    mab: demoId(27),
    zoster: demoId(10),
    chikungunya: demoId(2),
    typhoid: demoId(6),
  };
  if (db.vaccines.some((v) => v.id === demoId(1))) return ids;
  const state = catalogState(session);
  const base = { status: "active" as const, version: 1, createdAt: now(), updatedAt: now() };
  const other = session.units.find((u) => u.id !== session.activeUnitId);
  const expiresOn = (days: number) =>
    new Date(Date.parse(today(session)) + days * 86_400_000).toISOString().slice(0, 10);
  let next = 100;
  ROWS.forEach(([name, abbreviation, route, immunizerType, presentations, doses, price, aliases], i) => {
    const vaccine = C.VaccineSchema.parse({
      ...base,
      id: demoId(i + 1),
      name,
      abbreviation,
      route,
      immunizerType,
      cardGroup: (abbreviation && GROUPS[abbreviation]) || null,
      alsoCovers: abbreviation === "Hexa acelular" ? ["hepatitis_b"] : [],
      sipniCode: officialCode(abbreviation),
      productCount: 0,
    });
    db.vaccines.push(vaccine);
    if (aliases.length)
      state.aliases[vaccine.id] = aliases.map((alias) => ({ alias, kind: "popular", created: stamp(session) }));
    if (price !== null)
      prices.push({
        id: demoId(5000 + i),
        itemKind: "vaccine",
        itemId: vaccine.id,
        unitId: null,
        unitName: null,
        price: `${price}.00`,
        validFrom: "2026-01-01T00:00:00Z",
        created: stamp(session),
        cancelled: null,
      });
    // A mesma vacina com preço próprio na outra unidade: prova que a tela não mistura as duas.
    if (abbreviation === "MenB" && other)
      prices.push({
        id: demoId(5900),
        itemKind: "vaccine",
        itemId: vaccine.id,
        unitId: other.id,
        unitName: other.name,
        price: "765.00",
        validFrom: "2026-01-01T00:00:00Z",
        created: stamp(session),
        cancelled: null,
      });
    for (let n = 0; n < presentations; n++) {
      const product = C.VaccineProductSchema.parse({
        ...base,
        id: demoId(++next),
        vaccineId: vaccine.id,
        vaccineName: vaccine.name,
        sipniCode: null,
        rndsManufacturerCode: i % 4 === 3 ? null : C.RNDS_MANUFACTURERS[(i + n) % 5]!.code,
        manufacturer: `Laboratório Exemplo ${"ABCDE"[(i + n) % 5]}`,
        tradeName: `${abbreviation} Exemplo ${n + 1}`,
        anvisaRegistration: String(2_000_000_000_000 + next),
        gtin: null,
        dosesPerVial: i % 9 === 0 ? 10 : 1,
        vialsPerPack: n ? 10 : 1,
        openVialHours: i % 9 === 0 ? 6 : null,
        storageMinC: 2,
        storageMaxC: 8,
        locked: false,
        ncm: i % 5 === 4 ? null : "30024100",
      });
      db.products.push(product);
      const here = n ? Math.floor(doses / 3) : doses - Math.floor(doses / 3) * (presentations - 1);
      for (const [unit, amount] of [
        [session.activeUnitId, here],
        // Onde não há saldo aqui, a outra unidade sintética tem: mostra o "disponível em outra unidade".
        [other?.id, n === 0 ? (doses ? Math.floor(doses / 2) : 15) : 0],
      ] as const)
        if (unit && amount > 0)
          post(stock, session, {
            unitId: unit,
            lot: ensureLot(stock, db, {
              productId: product.id,
              lotNumber: `EX${next}${unit === session.activeUnitId ? "A" : "B"}`,
              expiresOn: expiresOn(60 + i * 12),
            }),
            kind: "opening",
            onHandDelta: amount,
            reason: "Massa sintética",
          });
    }
  });
  return ids;
}
