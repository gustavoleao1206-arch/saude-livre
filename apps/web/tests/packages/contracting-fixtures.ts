import * as C from "@sl/contracts";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createPackagesMock } from "@/mocks/packages/data";
import { configureTermUnits, packageTermControls } from "@/mocks/packages/terms";
import { getPatientStore, patientId } from "@/mocks/patients/store";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { admin, reception, reset } from "../commerce/fixtures";

/** As pessoas fictícias da família: Clara tem mãe, pai e avó vinculados; Davi, só a mãe. */
export const family = {
  ana: patientId(1),
  bruno: patientId(2),
  clara: patientId(3),
  davi: patientId(4),
  eva: patientId(5),
  hugo: patientId(8),
};
export const person = (id: string) => getPatientStore(admin().tenant.id).people.find((p) => p.id === id)!;
export const db = () => getCommerceStore(admin());

/** Pacote de 3 doses por R$ 240,00, com prazo de 12 meses e o termo oficial publicado. */
export async function setupContracting({ configured = true } = {}) {
  reset();
  packageTermControls.signature = "simulated";
  const s = admin();
  const api = createPackagesMock(s);
  const sales = createSalesMock(s);
  const vaccine = getSuppliesStore(s).vaccines.find((v) => v.status === "active")!;
  const pack = await api.create({
    name: "Pacote sintético",
    ageFromMonths: 0,
    ageToMonths: null,
    usageMonths: 12,
    items: [{ vaccineId: vaccine.id, doses: 3, intervalDays: 30 }],
  });
  await sales.createPrice({ itemKind: "vaccine", itemId: vaccine.id, unitId: s.activeUnitId!, price: "100.00" });
  await sales.createPrice({ itemKind: "package", itemId: pack.id, unitId: null, price: "240.00" });
  const term = await api.draftTerm({ body: C.PACKAGE_TERM_MODEL_BODY });
  await api.publishTerm(term.id);
  if (configured) configureTermUnits(s);
  return { api, sales, pack, vaccine };
}
type Fixture = Awaited<ReturnType<typeof setupContracting>>;
export async function contractSale(
  { sales, pack }: Fixture,
  {
    beneficiary,
    payer,
    parties,
    confirm = true,
    pay = true,
    unitId = admin().activeUnitId!,
  }: {
    beneficiary: string;
    payer: string;
    parties?: C.PackagePartiesRequest;
    confirm?: boolean;
    pay?: boolean;
    unitId?: string;
  },
) {
  const item = { itemKind: "package" as const, itemId: pack.id, beneficiaryPersonId: beneficiary, quantity: 1 };
  let sale = await sales.create({ unitId, payerPersonId: payer, items: [{ ...item, ...(parties && { parties }) }] });
  if (confirm) {
    sale = await sales.confirm(sale.id, { version: sale.version });
    // Quem tem o caixa aberto na massa fictícia é a Recepção.
    if (pay)
      sale = await createSalesMock(reception()).pay(sale.id, {
        method: "pix",
        amount: "240.00",
        pixE2eId: `E${"7".repeat(31)}`,
      });
  }
  return { sale, itemId: sale.items[0]!.id };
}
