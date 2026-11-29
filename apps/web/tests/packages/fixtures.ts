import { createPackagesMock } from "@/mocks/packages/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { admin, reception, payer, input } from "../commerce/fixtures";
export async function setupPackage(publish = true) {
  const s = admin(),
    api = createPackagesMock(s),
    sales = createSalesMock(s);
  const vaccines = getSuppliesStore(s)
    .vaccines.filter((v) => v.status === "active")
    .slice(0, 3);
  vaccines[0]!.cardGroup = "hepatitis_b";
  vaccines[1]!.cardGroup = "hepatitis_b";
  vaccines[2]!.cardGroup = "influenza";
  const pack = await api.create({
    name: "Pacote sintético",
    ageFromMonths: 2,
    ageToMonths: 24,
    items: [{ vaccineId: vaccines[0]!.id, doses: 3, intervalDays: 30 }],
  });
  await sales.createPrice({ itemKind: "vaccine", itemId: vaccines[0]!.id, unitId: s.activeUnitId!, price: "100.00" });
  await sales.createPrice({ itemKind: "package", itemId: pack.id, unitId: null, price: "240.00" });
  const term = await api.draftTerm({ body: "Conteúdo sintético exclusivo para teste de versão do termo." });
  if (publish) await api.publishTerm(term.id);
  return { api, sales, pack, vaccines, term };
}
export async function packageSale(confirm = true) {
  const fixture = await setupPackage();
  const sales = createSalesMock(reception());
  let sale = await sales.create(
    input({ items: [{ itemKind: "package", itemId: fixture.pack.id, beneficiaryPersonId: payer().id, quantity: 1 }] }),
  );
  if (confirm) sale = await sales.confirm(sale.id, { version: sale.version });
  const doses = (await sales.entitlements({ unitId: sale.unitId, saleId: sale.id })).items;
  return { ...fixture, sales, sale, doses };
}
