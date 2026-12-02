import { publicBrand } from "@/lib/api/public-brand";
import { LoginScreen } from "@/features/auth/components/login-screen";
import { SESSION_EXPIRED_PARAM } from "@/lib/api/session-redirect";
import { SessionExpiredNotice } from "./session-expired-notice";
export const metadata = { title: "Entrar" };
export default async function Page({ searchParams }: PageProps<"/login">) {
  // Só o valor fixo "1" conta (nenhum outro parâmetro do login é lido nem repassado).
  const expired = (await searchParams)[SESSION_EXPIRED_PARAM] === "1";
  return (
    <>
      {expired && <SessionExpiredNotice />}
      <LoginScreen brand={await publicBrand()} />
    </>
  );
}
