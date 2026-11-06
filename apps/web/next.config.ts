import type { NextConfig } from "next";

// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (segurança/infra). O Codex não deve editá-lo.
//
// cacheComponents/partialPrefetching estão DESLIGADOS de propósito: a prerenderização
// parcial é incompatível com a CSP estrita baseada em nonce (ver
// node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md e ADR-0005).
// Rever ao migrar para o Next 17, quando essas opções deixarão de ser opcionais.

const isProd = process.env.NODE_ENV === "production";
const apiInternalUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3333";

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
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // O navegador fala só com a origem do frontend; o Next repassa /api/* para a API.
  // Assim os cookies de sessão continuam first-party e não há CORS.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiInternalUrl}/api/:path*` }];
  },
};

export default nextConfig;
