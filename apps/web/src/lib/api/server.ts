// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
//
// Cliente tipado da API para Server Components / Route Handlers.
// Os tipos vêm do OpenAPI gerado em @sl/contracts (pnpm contracts:openapi).
import type { paths } from "@sl/contracts/openapi";
import createClient from "openapi-fetch";

export function serverApi() {
  // Endereço interno (não exposto ao navegador). Sem prefixo NEXT_PUBLIC_ de propósito.
  const baseUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3333";
  return createClient<paths>({ baseUrl, cache: "no-store" });
}
