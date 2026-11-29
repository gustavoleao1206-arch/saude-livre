import { AppointmentSchedulePage } from "@/features/appointments/schedule";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Grade da unidade" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AppointmentSchedulePage />
    </>
  );
}
