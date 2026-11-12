"use client";
// Sessão válida, mas sem contexto de trabalho: GET /me respondeu 403 `access.forbidden` porque a
// conta não tem nenhuma unidade ativa acessível (ex.: a unidade foi desativada). O layout da área
// logada traz o usuário para cá (lib/session/server.ts); daqui ele sai ou tenta de novo.
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { problemCodeInfo } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { logout } from "../data";
import { Feedback, StepHeading } from "./form-parts";

export function NoAccessScreen() {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const [message, setMessage] = useState("");
  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    setMessage("");
    try {
      await logout();
      router.replace("/login");
      router.refresh();
    } catch (error) {
      setMessage(problemMessage(error));
      setLeaving(false);
    }
  }
  return (
    <div className="space-y-6">
      <StepHeading title="Sem acesso no momento">
        <p>{problemCodeInfo("access.forbidden").message}</p>
        <p className="mt-2">
          Sua conta não tem nenhuma unidade ativa disponível. Procure o administrador da rede para revisar os seus
          vínculos.
        </p>
      </StepHeading>
      <Feedback message={message} />
      <Button className="w-full" loading={leaving} onClick={() => void signOut()}>
        Sair
      </Button>
      <Button asChild variant="link" className="w-full">
        <Link href="/dashboard">Tentar novamente</Link>
      </Button>
    </div>
  );
}
