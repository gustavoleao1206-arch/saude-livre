import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { SubscribedCalendarsPage } from "@/features/appointments/calendar/subscribed-calendars";

export const metadata = { title: "Calendários assinados" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <SubscribedCalendarsPage />
    </>
  );
}
