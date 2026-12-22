"use client";
import { createContext, useContext } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { canReceive, useTill, type TillState } from "../till";
import { registerSetupHref } from "./return";

/** Abrir o caixa e consultar de novo sem sair do atendimento (ADR-0063, 2.8). */
export const TillActions = createContext<{ consult: () => void; open: () => void }>({
  consult: () => {},
  open: () => {},
});

type Advice = { text: string; action: "consult" | "setup" | "open" | "mine" };
/** Um impedimento, uma orientação. Nulo quando o caixa pode receber ou ainda está sendo consultado. */
export function tillAdvice(till: TillState): Advice | null {
  if (till === "loading" || till === "restricted" || canReceive(till)) return null;
  if (till === "error")
    return { text: "Não foi possível consultar o caixa. Confira a conexão antes de receber.", action: "consult" };
  if (!till.mine) {
    if (!till.registers)
      return { text: "Esta unidade ainda não tem caixa cadastrado. Você já pode preparar vendas.", action: "setup" };
    if (till.free) return { text: "Caixa fechado. Abra o caixa para receber.", action: "open" };
    return { text: "Todos os caixas da unidade estão em uso por outras pessoas.", action: "consult" };
  }
  if (till.mine.status === "opening_review")
    return { text: "Abertura em revisão. Outra pessoa precisa recontar antes de você receber.", action: "consult" };
  if (till.mine.status === "submitted")
    return { text: "Contagem enviada para conferência. Para receber, abra outro caixa.", action: "mine" };
  if (till.mine.status === "recount")
    return { text: "Foi pedida uma recontagem do seu caixa. Conte de novo antes de receber.", action: "mine" };
  if (till.mine.dayOver)
    return { text: "Seu caixa é de outro dia. Faça a sangria e o fechamento antes de receber.", action: "mine" };
  return { text: "Confira a situação do seu caixa antes de receber.", action: "mine" };
}

export function TillNotice() {
  const till = useTill();
  const { consult, open } = useContext(TillActions);
  const session = useSession();
  const path = usePathname();
  const search = useSearchParams();
  const advice = tillAdvice(till);
  if (!advice) return null;
  const maySetup =
    session.networkPermissions.includes("finance.settings.manage") && session.permissions.includes("finance.read");
  const again = (
    <Button type="button" size="sm" variant="outline" onClick={consult}>
      Consultar de novo
    </Button>
  );
  return (
    <aside
      aria-label="Situação do caixa"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
    >
      <Wallet className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 basis-52">
        {advice.text}
        {advice.action === "setup" && !maySetup && " Peça o cadastro ao Financeiro."}
      </p>
      <div className="flex flex-wrap gap-2">
        {advice.action === "setup" && maySetup && (
          <Button asChild size="sm">
            <Link href={registerSetupHref(path, search.toString())} prefetch={false}>
              Cadastrar caixa
            </Link>
          </Button>
        )}
        {(advice.action === "consult" || advice.action === "setup") && again}
        {advice.action === "open" && (
          <Button type="button" size="sm" onClick={open}>
            Abrir caixa
          </Button>
        )}
        {advice.action === "mine" && (
          <Button asChild size="sm" variant="outline">
            <Link href="/caixa" prefetch={false}>
              Ver meu caixa
            </Link>
          </Button>
        )}
      </div>
    </aside>
  );
}
