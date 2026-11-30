import { NotificationSettingsPage } from "@/features/notifications/settings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Rotinas de avisos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <NotificationSettingsPage />
    </>
  );
}
