import { AppointmentFollowUpPage } from "@/features/appointments/follow-up";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Pendências da recepção" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AppointmentFollowUpPage />
    </>
  );
}
