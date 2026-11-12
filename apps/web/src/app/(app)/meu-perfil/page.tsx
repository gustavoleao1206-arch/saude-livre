import { ProfileScreen } from "@/features/profile/components/profile-screen";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Meu perfil" };
export default async function Page() {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ProfileScreen />
    </>
  );
}
