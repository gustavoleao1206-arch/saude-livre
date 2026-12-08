import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ReservationsPage } from "@/features/stock/automation/reservations";
export const metadata = { title: "Reservas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ReservationsPage />
    </>
  );
}
