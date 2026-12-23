// ARQUIVO SENSÍVEL (segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).

/** Gera um nonce imprevisível (128 bits) por requisição. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64");
}

/**
 * Content Security Policy do frontend.
 *
 * - Scripts: apenas os do próprio site com o nonce da requisição ('strict-dynamic').
 * - Estilos: 'unsafe-inline' é aceito porque componentes (gráficos, Radix) geram
 *   atributos style; CSS não executa código. Scripts continuam estritos.
 * - Nenhum recurso de terceiros (fontes são embutidas pelo next/font).
 */
export function buildCsp({ nonce, isDev }: { nonce: string; isDev: boolean }): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "blob:", "data:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...(isDev ? ["ws:"] : [])],
    "worker-src": ["'self'", "blob:"],
    // (ADR-0064) Só o documento que a própria tela abriu da memória: o PDF ao lado dos campos. Nenhuma página, nem a do
    // próprio site, entra num quadro, e o endereço blob herda esta política (scripts só com o nonce).
    "frame-src": ["blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
  return isDev ? policy : `${policy}; upgrade-insecure-requests`;
}
