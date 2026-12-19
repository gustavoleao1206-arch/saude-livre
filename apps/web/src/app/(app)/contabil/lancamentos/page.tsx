import { EntriesPage } from "@/features/accounting/entries";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Lançamentos" };
type Query = Record<string, string | string[] | undefined>;
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const session = await requireSession();
  const query = await searchParams;
  // A tela só aceita o CNPJ, o mês e a conta que existem na rede; o resto do endereço é ignorado.
  const text = (key: string) => (typeof query[key] === "string" ? query[key] : undefined);
  const from = { scope: text("escopo"), month: text("mes"), accountId: text("conta") };
  return (
    <>
      <SessionSync session={session} />
      <EntriesPage key={JSON.stringify(from)} from={from} />
    </>
  );
}
