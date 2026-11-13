// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados de fornecedores da rede (M03 2.4.3, rotas da seção 4.1). Ler: `suppliers.read`;
// gerir: `suppliers.manage` de rede. Até a integração (C-11), delega à API fictícia em memória
// `@/mocks/supplies/suppliers` (T-0008); a C-11 troca o corpo pela API real, sem mudar a interface.
//
// - `licenseStatus` vem calculado (`supplierLicenseStatus`, fuso da unidade): licença vencida ou sem
//   validade recusa pedido novo (`supplier.license_expired`) e põe o recebimento em quarentena.
// - O contato comercial é dado de pessoa natural (LGPD): só na tela do fornecedor, nunca em URL,
//   console ou storage.
import type * as C from "@sl/contracts";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";

export interface SuppliersData {
  /** `GET /suppliers` (cursor; situação, licença e busca por razão social, nome fantasia ou CNPJ). */
  list(query: C.SupplierListQuery): Promise<C.SupplierPage>;
  /** `GET /suppliers/:id`. */
  get(id: string): Promise<C.Supplier>;
  /** `POST /suppliers` → 201 (`Idempotency-Key` obrigatório; `supplier.cnpj_duplicate`). */
  create(input: C.SupplierCreateRequest): Promise<C.Supplier>;
  /** `PATCH /suppliers/:id` com `version` (o CNPJ não muda). */
  update(id: string, input: C.SupplierUpdateRequest): Promise<C.Supplier>;
  /** `POST /suppliers/:id/deactivate` com `version`. */
  deactivate(id: string, input: C.VersionedRequest): Promise<C.Supplier>;
  /** `POST /suppliers/:id/reactivate` com `version`. */
  reactivate(id: string, input: C.VersionedRequest): Promise<C.Supplier>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createSuppliersData(session: C.SessionContext): SuppliersData {
  return createSuppliersMock(session);
}
