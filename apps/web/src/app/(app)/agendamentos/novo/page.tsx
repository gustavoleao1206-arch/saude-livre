import { NewAppointmentPage } from "@/features/appointments/new";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Novo agendamento" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <NewAppointmentPage />
    </>
  );
}
