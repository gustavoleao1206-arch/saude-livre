import { PricesPage } from "@/features/sales/prices";
import { priceRedesignUnits } from "@/features/sales/price-table/units";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Preços e serviços" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PricesPage redesignUnits={priceRedesignUnits(session)} />
    </>
  );
}
