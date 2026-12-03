// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M15d, ADR-0029). O Codex pode IMPORTAR, não editar.
//
// A marca do ENDEREÇO para a tela de login (Server Component): o nome e o logotipo da rede dona do domínio em que a
// pessoa está, ou `tenant: null` para a marca do produto, e se o aviso "Ambiente de demonstração" aparece. Sem sessão.
// O endereço vem do `Host` da requisição (o Traefik repassa o domínio público); um endereço forjado só mostra a marca
// pública de outro domínio, o mesmo que visitar esse domínio.
import { normalizeHostname, type PublicBrand, PublicBrandSchema } from "@sl/contracts";
import { headers } from "next/headers";
import { cache } from "react";
import { serverApi } from "./server";

/**
 * Sem endereço válido ou com a API fora do ar: a marca do produto, com o aviso de demonstração e sem a redefinição por
 * e-mail (o "Esqueci a senha" manda procurar o administrador; ADR-0035) — o lado seguro.
 */
const PRODUCT_BRAND: PublicBrand = { tenant: null, demonstration: true, passwordResetByEmail: false };

/** Uma leitura por requisição: o layout das telas de acesso e a página de login usam a mesma marca. */
export const publicBrand = cache(async (): Promise<PublicBrand> => {
  const host = normalizeHostname((await headers()).get("host") ?? "");
  if (!host) return PRODUCT_BRAND;
  try {
    const api = await serverApi();
    const { data } = await api.GET("/api/v1/public/brand", { params: { query: { host } } });
    const parsed = PublicBrandSchema.safeParse(data);
    return parsed.success ? parsed.data : PRODUCT_BRAND;
  } catch {
    return PRODUCT_BRAND;
  }
});
