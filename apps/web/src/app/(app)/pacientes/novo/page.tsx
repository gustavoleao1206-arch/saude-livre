import { PatientFormPage } from "@/features/patients/form";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Novo cadastro" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.write") ? <PatientFormPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
