import { UuidSchema } from "@sl/contracts";
import { CashPage } from "@/features/cash/session";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Frente de caixa" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ receber?: string; unidade?: string }>;
}) {
  const session = await requireSession();
  const query = await searchParams;
  const resume = query.unidade === session.activeUnitId ? UuidSchema.safeParse(query.receber).data : undefined;
  return (
    <>
      <SessionSync session={session} />
      <CashPage resume={resume} />
    </>
  );
}
