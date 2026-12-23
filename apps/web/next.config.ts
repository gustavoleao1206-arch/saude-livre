import type { NextConfig } from "next";

// ARQUIVO SENSÍVEL (segurança/infra): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// cacheComponents/partialPrefetching estão DESLIGADOS de propósito: a prerenderização
// parcial é incompatível com a CSP estrita baseada em nonce (ver
// node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md e ADR-0005).
// Rever ao migrar para o Next 17, quando essas opções deixarão de ser opcionais.

const isProd = process.env.NODE_ENV === "production";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // (ADR-0067) O proxy guarda o corpo em memória até este limite e, acima dele, corta o resto sem avisar. O maior arquivo
    // aceito é o contrato em PDF, de 15 MB (`CONTRACT_DOCUMENT_MAX_BYTES`); quem recusa o que passa disso é a API.
    proxyClientMaxBodySize: "16mb",
  },
  turbopack: {
    rules: {
      // O Tailwind só nos CSS globais. Com `as: "*.css"`, um `.module.css` virava CSS global e o
      // `styles.x` chegava `undefined` na tela; sem a regra, o Turbopack trata o arquivo como CSS Module.
      "*.css": {
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // O navegador fala só com a origem do frontend: /api/* é repassado à API pelo route handler
  // src/app/api/[...path]/route.ts (API_INTERNAL_URL lida em execução, não no build). Assim os
  // cookies de sessão continuam first-party, não há CORS e o IP do cliente chega à API sem poder
  // ser forjado (src/lib/api/forwarding.ts). Sem `rewrites` de /api: o rewrite do Next repassava o
  // X-Forwarded-For do navegador sem alterar (revisão da C-04a).
};

export default nextConfig;
