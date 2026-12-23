import { PatientFormEntry } from "@/features/patients/redesign/entry";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Novo cadastro" };
type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
export default async function Page({ searchParams }: Props) {
  const session = await requireSession();
  const params = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("patients.write") ? (
        <PatientFormEntry params={params} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
