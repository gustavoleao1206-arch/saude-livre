// Um pedido do navegador SEGURADO no ar (E2E): o teste decide quando ele chega à API e quando a resposta volta.
//
// Reproduz, sem depender da carga da máquina, o pedido que saiu ANTES da troca do token da sessão (unidade ativa ou
// senha) e só é atendido DEPOIS dela: o cookie que segue para a API é o do momento em que o pedido saiu.
import { expect, type BrowserContext, type Page, type Request, type Response, type Route } from "@playwright/test";

export interface HeldRequest {
  /** O pedido já saiu do navegador e está seguro. */
  readonly sent: Promise<void>;
  /** Solta o pedido e devolve a primeira resposta (a do pedido segurado). */
  release(): Promise<Response>;
  /** Status das respostas do MESMO endereço (com a query) desde que o pedido foi solto, em ordem. */
  readonly statuses: number[];
}

/** Entrega o pedido à API com o cookie antigo; o Set-Cookie da resposta vale para o navegador, como na rede. */
async function answerFromApi(route: Route, cookie: string): Promise<void> {
  // Um cabeçalho `cookie` explícito vence o cookie atual do contexto.
  await route.fulfill({ response: await route.fetch({ headers: { ...route.request().headers(), cookie } }) });
}

/**
 * Segura o PRÓXIMO GET de `path` (sem contar a query); os seguintes passam direto. `answer` troca a resposta da API por
 * outra (na API fictícia, que não troca o token). Fecha a página aberta (about:blank): uma leitura dela seria segurada
 * no lugar da leitura da próxima página e morreria na navegação. Depois desta chamada, navegue com `goto`.
 */
export async function holdNextGet(
  page: Page,
  context: BrowserContext,
  path: string,
  answer: (route: Route, cookie: string) => Promise<void> = answerFromApi,
): Promise<HeldRequest> {
  await page.goto("about:blank");
  const sent = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const statuses: number[] = [];
  let heldUrl: string | null = null;
  let free = false;
  // Em desenvolvimento o React monta os efeitos duas vezes: a segunda leitura, igual, passa direto e não conta.
  const others = new Set<Request>();
  const same = (request: Request) => heldUrl !== null && request.url() === heldUrl && request.method() === "GET";
  const settled = (request: Request) => void others.delete(request);
  page.on("request", (request) => {
    if (!free && same(request)) others.add(request);
  });
  page.on("requestfinished", settled);
  page.on("requestfailed", settled);
  page.on("response", (response) => {
    if (free && same(response.request())) statuses.push(response.status());
  });
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (heldUrl !== null || route.request().method() !== "GET") return route.fallback();
      heldUrl = route.request().url();
      const cookie = (await context.cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");
      sent.resolve();
      await released.promise;
      await answer(route, cookie);
    },
  );
  return {
    sent: sent.promise,
    statuses,
    async release() {
      await expect.poll(() => others.size).toBe(0);
      free = true;
      const response = page.waitForResponse((r) => r.url() === heldUrl && r.request().method() === "GET");
      released.resolve();
      return response;
    },
  };
}
