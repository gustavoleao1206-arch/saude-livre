import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockAssistantPage } from "@/features/stock/insights/assistant";
export const metadata = { title: "Assistente do estoque" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockAssistantPage />
    </>
  );
}
