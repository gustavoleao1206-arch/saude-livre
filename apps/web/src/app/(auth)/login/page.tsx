import { publicBrand } from "@/lib/api/public-brand";
import { LoginScreen } from "@/features/auth/components/login-screen";
import { SESSION_EXPIRED_PARAM, TENANT_SUSPENDED_PARAM } from "@/lib/api/session-redirect";
import { SessionEndedNotice, type SessionEndedReason } from "./session-ended-notice";
export const metadata = { title: "Entrar" };
export default async function Page({ searchParams }: PageProps<"/login">) {
  // Só o valor fixo "1" conta (nenhum outro parâmetro do login é lido nem repassado). A rede suspensa vem antes: é
  // o motivo que a pessoa precisa saber (entrar de novo não resolve).
  const params = await searchParams;
  const reason: SessionEndedReason | null =
    params[TENANT_SUSPENDED_PARAM] === "1"
      ? "auth.tenant_suspended"
      : params[SESSION_EXPIRED_PARAM] === "1"
        ? "auth.session_expired"
        : null;
  return (
    <>
      {reason && <SessionEndedNotice reason={reason} />}
      <LoginScreen brand={await publicBrand()} />
    </>
  );
}
