import { PatientsPage } from "@/features/patients/search";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Pacientes" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.read") ? <PatientsPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
