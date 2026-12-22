import { UuidSchema } from "@sl/contracts";
import { notFound } from "next/navigation";
import { PatientFormEntry } from "@/features/patients/redesign/entry";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Editar cadastro" };
type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};
export default async function Page({ params, searchParams }: Props) {
  const session = await requireSession();
  const { id } = await params;
  if (!UuidSchema.safeParse(id).success) notFound();
  const query = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.write") ? (
        <PatientFormEntry id={id} params={query} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
