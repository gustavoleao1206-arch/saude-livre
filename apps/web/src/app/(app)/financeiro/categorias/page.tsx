import { CategoriesPage } from "@/features/finance/categories";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Categorias financeiras" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CategoriesPage />
    </>
  );
}
