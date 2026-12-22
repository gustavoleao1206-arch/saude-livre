"use client";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from "react";
import { CASH_SESSION_STATUS_LABELS, type CashSessionMine, type SessionContext } from "@sl/contracts";
import { createCashData } from "@/features/cash/data";

export type TillState =
  { mine: CashSessionMine | null; registers: number; free: boolean } | "loading" | "restricted" | "error";
export const Till = createContext<TillState>("restricted");
export function useTill() {
  return useContext(Till);
}
export function canReceive(till: TillState) {
  return typeof till === "object" && till.mine?.status === "open" && !till.mine.dayOver;
}
/** O nome curto da situação, no cabeçalho. Falha de consulta nunca vira "sem caixa". */
export function tillLabel(till: TillState) {
  if (typeof till === "string")
    return { restricted: "Caixa restrito", loading: "Consultando caixa…", error: "Caixa sem conexão" }[till];
  if (till.mine)
    return (
      till.mine.register.name +
      " · " +
      (till.mine.dayOver
        ? "Dia encerrado"
        : till.mine.status === "open"
          ? "Aberto"
          : CASH_SESSION_STATUS_LABELS[till.mine.status])
    );
  if (!till.registers) return "Sem caixa cadastrado";
  return till.free ? "Caixa fechado" : "Caixas ocupados";
}

/** A sessão oficial da pessoa na unidade ativa: relida a cada 30 s, ao voltar à aba e quando a sessão muda. */
export function useTillState(session: SessionContext) {
  const unitId = session.activeUnitId;
  const cash = useMemo(() => createCashData(session), [session]);
  const canOperate = session.permissions.includes("sales.cash.operate");
  const [till, setTill] = useState<TillState>(canOperate ? "loading" : "restricted");
  const run = useRef<() => void>(() => {});
  useEffect(() => {
    if (!canOperate) return;
    let seq = 0;
    const refresh = async () => {
      if (document.hidden) return;
      const current = ++seq;
      try {
        const { session: mine } = await cash.current({ unitId });
        const registers = mine ? [] : (await cash.options({ unitId })).registers;
        if (current === seq) setTill({ mine, registers: registers.length, free: registers.some((r) => !r.busy) });
      } catch {
        if (current === seq) setTill("error");
      }
    };
    const refreshNow = () => {
      void refresh();
    };
    run.current = refreshNow;
    refreshNow();
    const timer = setInterval(refreshNow, 30000);
    window.addEventListener("focus", refreshNow);
    document.addEventListener("visibilitychange", refreshNow);
    window.addEventListener("cash-session-changed", refreshNow);
    return () => {
      seq++;
      clearInterval(timer);
      window.removeEventListener("focus", refreshNow);
      document.removeEventListener("visibilitychange", refreshNow);
      window.removeEventListener("cash-session-changed", refreshNow);
    };
  }, [canOperate, unitId, cash]);
  /** Nova consulta a pedido da pessoa: mostra o progresso em vez do resultado antigo. */
  const consult = useCallback(() => {
    setTill("loading");
    run.current();
  }, []);
  return { till, canOperate, consult };
}
