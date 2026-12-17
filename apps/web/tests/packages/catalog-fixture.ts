import { PackageOfferBookSchema, VaccinePackageSchema, type VaccinePackage } from "@sl/contracts";

const identifier = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const synthetic = "2026-06-15T01:59:00.000Z";
const versioned = (n: number) => identifier(1000 + n);
export function packageFixture(n = 1, name = "Proteção de férias"): VaccinePackage {
  return VaccinePackageSchema.parse({
    id: identifier(100 + n),
    name,
    description: "Anotação interna reservada",
    ageFromMonths: 0,
    ageToMonths: 48,
    status: "active",
    version: 1,
    current: {
      id: versioned(n),
      number: 1,
      usageMonths: 12,
      units: [],
      items: [
        {
          position: 1,
          vaccineId: identifier(1),
          vaccineName: "Influenza",
          doses: 3,
          intervalDays: null,
          cardGroup: "influenza",
        },
        {
          position: 2,
          vaccineId: identifier(2),
          vaccineName: "Febre amarela",
          doses: 2,
          intervalDays: null,
          cardGroup: "yellow_fever",
        },
      ],
      totalDoses: 5,
      created: { userId: identifier(7), name: "Administrador Exemplo", at: synthetic },
    },
    createdAt: synthetic,
    updatedAt: synthetic,
  });
}
export function catalogFixture(unitId: string, packages: VaccinePackage[]) {
  return PackageOfferBookSchema.parse({
    unitId,
    asOf: synthetic,
    termId: identifier(8),
    discountLimitPercent: "10.00",
    vaccines: [
      { id: identifier(1), name: "Influenza", price: "200.00", available: 1, cost: "126.0000", costAt: synthetic },
      { id: identifier(2), name: "Febre amarela", price: "200.00", available: 2, cost: "126.0000", costAt: synthetic },
    ],
    packages: packages.map((p) => ({ id: p.id, price: "900.00", validFrom: synthetic, source: "network" })),
  });
}
