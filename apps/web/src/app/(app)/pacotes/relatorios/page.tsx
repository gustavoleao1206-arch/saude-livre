import { redirect } from "next/navigation";
import { requireSession } from "@/lib/session/server";
export const metadata = { title: "Relatórios de pacotes" };
export default async function Page() {
  await requireSession();
  redirect("/relatorios/pacotes");
  return null;
}
