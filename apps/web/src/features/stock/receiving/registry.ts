"use client";
import { useCallback, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { createCatalogData } from "@/features/catalog/data";
import { allPages, useDebounced, useLoad, useStock } from "../shared";
import type { SupplierState } from "./model";

/** Um cadastro que a conferência consulta: cada um carrega, falha e se repete sozinho, sem travar os outros. */
export type Remote<T> =
  | { status: "loading"; reload: () => void }
  | { status: "error"; denied: boolean; error: unknown; reload: () => void }
  | { status: "ready"; data: T; reload: () => void };

const DENIED: readonly string[] = ["access.forbidden", "access.unit_not_allowed"];
export function remoteOf<T>(state: { data?: T; error?: unknown; loading: boolean; reload: () => void }): Remote<T> {
  const { data, error, reload } = state;
  // O que já carregou continua valendo durante uma atualização, mesmo que ela falhe.
  if (data !== undefined) return { status: "ready", data, reload };
  if (error === undefined) return { status: "loading", reload };
  return { status: "error", denied: error instanceof ProblemError && DENIED.includes(error.code), error, reload };
}
/** `what` com o artigo: "as apresentações" vira "às apresentações". */
export const deniedMessage = (what: string) =>
  `Seu perfil não tem acesso ${what.replace(/^as /, "às ").replace(/^os /, "aos ")}. Peça a quem administra a rede.`;
export const dataOf = <T>(remote: Remote<T[]>): T[] => (remote.status === "ready" ? remote.data : []);

export interface Registry {
  products: Remote<C.VaccineProduct[]>;
  consumables: Remote<C.Consumable[]>;
  equipment: Remote<C.ColdEquipment[]>;
  addProduct: (saved: C.VaccineProduct) => void;
  addConsumable: (saved: C.Consumable) => void;
}
export function useRegistry(): Registry {
  const { session, cold, unitId } = useStock();
  const catalog = useMemo(() => createCatalogData(session), [session]);
  // O que foi cadastrado durante a conferência entra na lista na hora, sem recarregar a nota.
  const [newProducts, setNewProducts] = useState<C.VaccineProduct[]>([]);
  const [newConsumables, setNewConsumables] = useState<C.Consumable[]>([]);
  const products = remoteOf(
    useLoad(useCallback(() => allPages((cursor) => catalog.listProducts({ cursor, status: "active" })), [catalog])),
  );
  const consumables = remoteOf(
    useLoad(useCallback(() => allPages((cursor) => catalog.listConsumables({ cursor, status: "active" })), [catalog])),
  );
  const equipment = remoteOf(
    useLoad(useCallback(async () => (await cold.equipments({ unitId, status: "active" })).items, [cold, unitId])),
  );
  return {
    products: withNew(products, newProducts),
    consumables: withNew(consumables, newConsumables),
    equipment,
    addProduct: useCallback((saved) => setNewProducts((old) => [...old, saved]), []),
    addConsumable: useCallback((saved) => setNewConsumables((old) => [...old, saved]), []),
  };
}
function withNew<T extends { id: string }>(remote: Remote<T[]>, added: T[]): Remote<T[]> {
  if (remote.status !== "ready" || !added.length) return remote;
  const known = new Set(remote.data.map((v) => v.id));
  return { ...remote, data: [...remote.data, ...added.filter((v) => !known.has(v.id))] };
}

export interface SupplierLookup {
  state: SupplierState;
  reload: () => void;
  orders: C.StockReceiptOrderItemOption[];
  /** Os pedidos ainda estão sendo consultados: a tela não solta o vínculo escolhido. */
  checkingOrders: boolean;
  branchPurchase: string | null;
}
/** O fornecedor pelo CNPJ do emitente, com os pedidos dele a receber nesta unidade. */
export function useSupplier(typedCnpj: string): SupplierLookup {
  const { stock, unitId } = useStock();
  const cnpj = C.normalizeCnpj(typedCnpj);
  const settled = useDebounced(cnpj, 300);
  const valid = C.isValidCnpj(cnpj);
  const wanted = valid && settled === cnpj ? cnpj : "";
  const load = useLoad(
    useCallback(
      () => (wanted ? stock.receiptOptions({ unitId, issuerCnpj: wanted }) : Promise.resolve(null)),
      [stock, unitId, wanted],
    ),
  );
  const found = load.data;
  const state: SupplierState = !valid
    ? { status: "waiting" }
    : load.error !== undefined && !found
      ? { status: "error", error: load.error }
      : !wanted || !found
        ? { status: "loading" }
        : found.ownNote
          ? { status: "own" }
          : !found.supplier
            ? { status: "missing" }
            : found.supplier.status === "inactive"
              ? { status: "inactive" }
              : { status: "ready", id: found.supplier.id, name: found.supplier.name };
  return {
    state,
    reload: load.reload,
    orders: found?.orderItems ?? [],
    checkingOrders: state.status === "loading" || state.status === "error",
    branchPurchase: found && !found.ownNote ? (found.branchPurchase?.headOfficeUnit ?? null) : null,
  };
}
