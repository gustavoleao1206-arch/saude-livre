import { UserDetailPage } from "@/features/admin/users";
import { BackToSends } from "@/features/official-records/back";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes do usuário" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <BackToSends />
      <UserDetailPage id={id} />
    </>
  );
}
