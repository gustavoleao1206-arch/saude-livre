import { UuidSchema } from "@sl/contracts";
import { notFound } from "next/navigation";
import { PatientDetailPage } from "@/features/patients/detail";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes do cadastro" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!UuidSchema.safeParse(id).success) notFound();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.read") ? (
        <PatientDetailPage id={id} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
