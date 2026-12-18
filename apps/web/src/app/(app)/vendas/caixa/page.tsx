import { UuidSchema } from "@sl/contracts";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/session/server";
export const metadata = { title: "Frente de caixa" };
/** Endereço antigo do caixa (ADR-0052): favoritos e avisos guardados levam à Frente de caixa, com o recebimento. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ receber?: string; unidade?: string }>;
}) {
  await requireSession();
  const query = await searchParams;
  const next = new URLSearchParams();
  for (const key of ["receber", "unidade"] as const) {
    const id = UuidSchema.safeParse(query[key]).data;
    if (id) next.set(key, id);
  }
  return redirect(next.size ? `/caixa?${next}` : "/caixa");
}
