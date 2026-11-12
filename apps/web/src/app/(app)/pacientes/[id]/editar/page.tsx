import { UuidSchema } from "@sl/contracts";
import { notFound } from "next/navigation";
import { PatientFormPage } from "@/features/patients/form";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Editar cadastro" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!UuidSchema.safeParse(id).success) notFound();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.write") ? (
        <PatientFormPage id={id} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
