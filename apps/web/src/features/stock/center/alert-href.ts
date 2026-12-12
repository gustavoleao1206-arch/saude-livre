import type * as C from "@sl/contracts";
export function alertHref(a: Pick<C.StockAlert, "kind" | "entityType" | "entityId"> & { vaccineId?: string | null }) {
  if (a.entityType === "stock_block") return `/estoque/bloqueios/${a.entityId}`;
  if (a.entityType === "unit") return "/estoque/inventarios";
  if (a.entityType === "stock_open_vial") return "/estoque/lotes#frascos-abertos";
  if (a.entityType === "vaccine") return `/estoque/atual?vacina=${a.vaccineId ?? a.entityId}`;
  const base = {
    lot: "/estoque/lotes",
    recall: "/estoque/recolhimentos",
    supplier: "/fornecedores",
    cold_equipment: "/estoque/cadeia-de-frio",
    purchase_order: "/compras",
    receipt: "/estoque/recebimentos",
    stock_transfer: "/estoque/transferencias",
    stock_inventory: "/estoque/inventarios",
    stock_request: "/estoque/aprovacoes",
    balance: "/estoque/lotes",
  }[a.entityType];
  return ["supplier", "cold_equipment", "purchase_order", "receipt", "stock_transfer", "stock_inventory"].includes(
    a.entityType,
  )
    ? `${base}/${a.entityId}`
    : `${base}#${a.entityId}`;
}
