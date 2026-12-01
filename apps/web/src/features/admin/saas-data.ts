// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M15, ADR-0027, ADR-0029 e ADR-0031). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da ADMINISTRAÇÃO SaaS na rede:
// - exportação completa da rede (`admin.data.export`, só de rede, sensível: só o Administrador): pedir, acompanhar,
//   baixar o ZIP cifrado (a senha chega por telefone ou pessoalmente, nunca pelo sistema), confirmar e cancelar;
// - marca da rede (`admin.settings.manage`, só de rede): nome de exibição, logotipo e os endereços (só leitura);
// - limites da rede (quem gere usuários, unidades ou as configurações): uso, limite e o aviso ao chegar perto.
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF em toda requisição, erros como
// `ProblemError`) e o `X-Unit-Id` da unidade ativa. Nos testes de componente, troque esta fachada no próprio arquivo:
// `vi.mock("@/features/admin/saas-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** O ZIP baixado: o arquivo, o nome que a API deu e o SHA-256 anunciado (para a tela mostrar e a pessoa conferir). */
export interface TenantExportFile {
  readonly fileName: string;
  readonly sha256: string | null;
  readonly blob: Blob;
}

export interface SaasData {
  /** `GET /tenant-exports`: as 20 últimas exportações da rede. */
  listExports(): Promise<C.TenantExportList>;
  /** `POST /tenant-exports` (`{ confirm: true }`): pede a exportação completa (uma aberta por vez). */
  requestExport(): Promise<C.TenantExport>;
  /** `POST /tenant-exports/:id/cancel`: cancela a pedida ou a pronta (o arquivo some do servidor). */
  cancelExport(id: string): Promise<C.TenantExport>;
  /** `POST /tenant-exports/:id/confirm`: confirma o recebimento (só depois de baixar; o arquivo some do servidor). */
  confirmExport(id: string): Promise<C.TenantExport>;
  /** `GET /tenant-exports/:id/file`: o ZIP cifrado (até 5 vezes por exportação, cada uma auditada). */
  downloadExport(id: string): Promise<TenantExportFile>;
  /** `GET /settings/brand`: nome de exibição, logotipo e endereços da rede. */
  brand(): Promise<C.BrandSettings>;
  /** `PATCH /settings/brand`: o nome de exibição (nulo volta ao nome da rede). */
  updateBrand(input: C.UpdateBrandSettingsRequest): Promise<C.BrandSettings>;
  /** `PUT /settings/brand/logo`: o arquivo escolhido (PNG, JPEG ou WebP, até 200 KB; a API confere os bytes). */
  uploadLogo(file: File): Promise<C.BrandSettings>;
  /** `DELETE /settings/brand/logo?sha256=`: só tira o logotipo que a tela mostra (o SHA-256 dele). */
  removeLogo(sha256: string): Promise<C.BrandSettings>;
  /** `GET /settings/limits`: unidades e usuários ativos, o limite (nulo sem limite) e o aviso `near` (80%). */
  limits(): Promise<C.TenantLimits>;
}

const FILE_NAME = /filename="([^"]+)"/;

/** Baixa o ZIP no navegador com o nome que a API deu. */
export function saveTenantExport(file: TenantExportFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** O logotipo antes de enviar: o mesmo limite da API, para a tela avisar sem esperar a rede. */
export function brandLogoProblem(file: File): string | null {
  if (!(C.BRAND_LOGO_TYPES as readonly string[]).includes(file.type)) return "Use um arquivo PNG, JPEG ou WebP.";
  if (file.size > C.BRAND_LOGO_MAX_BYTES) return "O logotipo pode ter até 200 KB.";
  return null;
}

export function createSaasData(session: C.SessionContext): SaasData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ id: parseInput(C.UuidSchema, id) });
  return {
    listExports: async () =>
      parseData(C.TenantExportListSchema, await browserApi.GET("/api/v1/tenant-exports", { params: { header } })),
    requestExport: async () =>
      parseData(
        C.TenantExportSchema,
        await browserApi.POST("/api/v1/tenant-exports", {
          params: { header },
          body: parseInput(C.CreateTenantExportRequestSchema, { confirm: true }),
        }),
      ),
    cancelExport: async (id) =>
      parseData(
        C.TenantExportSchema,
        await browserApi.POST("/api/v1/tenant-exports/{id}/cancel", { params: { path: byId(id), header } }),
      ),
    confirmExport: async (id) =>
      parseData(
        C.TenantExportSchema,
        await browserApi.POST("/api/v1/tenant-exports/{id}/confirm", { params: { path: byId(id), header } }),
      ),
    downloadExport: async (id) => {
      const result = await browserApi.GET("/api/v1/tenant-exports/{id}/file", {
        params: { path: byId(id), header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName =
        FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "exportacao-da-rede.zip";
      return { fileName, sha256: result.response.headers.get("x-content-sha256"), blob: result.data };
    },
    brand: async () =>
      parseData(C.BrandSettingsSchema, await browserApi.GET("/api/v1/settings/brand", { params: { header } })),
    updateBrand: async (input) =>
      parseData(
        C.BrandSettingsSchema,
        await browserApi.PATCH("/api/v1/settings/brand", {
          params: { header },
          body: parseInput(C.UpdateBrandSettingsRequestSchema, input),
        }),
      ),
    uploadLogo: async (file) => {
      const problem = brandLogoProblem(file);
      if (problem) throw new ProblemError(problemFromCode("brand.logo_invalid", { detail: problem }));
      return parseData(
        C.BrandSettingsSchema,
        await browserApi.PUT("/api/v1/settings/brand/logo", {
          params: { header: { ...header, "Content-Type": file.type } },
          // O corpo vai como os próprios bytes da imagem (a API recusa SVG e confere o tipo pelos bytes).
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
        }),
      );
    },
    limits: async () =>
      parseData(C.TenantLimitsSchema, await browserApi.GET("/api/v1/settings/limits", { params: { header } })),
    removeLogo: async (sha256) =>
      parseData(
        C.BrandSettingsSchema,
        await browserApi.DELETE("/api/v1/settings/brand/logo", {
          params: { header, query: parseInput(C.RemoveBrandLogoQuerySchema, { sha256 }) },
        }),
      ),
  };
}
