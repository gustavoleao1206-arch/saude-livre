// ARQUIVO SENSÍVEL (segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
import { headers } from "next/headers";

/**
 * Nonce CSP da requisição atual (definido em src/proxy.ts).
 * Use em Server Components para repassar a bibliotecas que injetam <script>
 * (ex.: <ThemeProvider nonce={await getCspNonce()}> do next-themes).
 */
export async function getCspNonce(): Promise<string | undefined> {
  return (await headers()).get("x-nonce") ?? undefined;
}
