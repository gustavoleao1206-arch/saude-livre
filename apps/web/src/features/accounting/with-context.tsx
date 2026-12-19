"use client";
import { useCallback, type ReactNode } from "react";
import type * as C from "@sl/contracts";
import { useLoad } from "@/features/purchases/shared";
import { LoadState } from "@/features/stock/shared";
import { NoCompany, useAccounting } from "./shared";

/** O início do Contábil, o mês aberto e os CNPJs: toda tela precisa deles para abrir. */
export function WithContext({
  children,
}: {
  children: (context: C.AccountingContext, reload: () => void) => ReactNode;
}) {
  const { api } = useAccounting();
  const state = useLoad(useCallback(() => api.context(), [api]));
  if (!state.data) return <LoadState state={state} />;
  if (!state.data.companies.length) return <NoCompany />;
  return children(state.data, state.reload);
}
