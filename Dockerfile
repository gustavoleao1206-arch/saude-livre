# =====================================================================================
# SAÚDE LIVRE CRM — imagem de produção (Coolify/Traefik)
#
# Web (Next.js, porta 3100) e API (NestJS, 127.0.0.1:3333) no MESMO container: a API não
# tem rota na borda nem porta na rede do Docker, e só o web a alcança pelo loopback
# (TRUST_PROXY=loopback). Topologia, variáveis e operação: infra/production/README.md.
#
# Build a partir da RAIZ do repositório (contexto filtrado por .dockerignore).
# =====================================================================================

# Mesma imagem no build e na execução: o binário nativo do @node-rs/argon2 e o schema
# engine do Prisma são escolhidos pela libc/arquitetura na instalação.
ARG NODE_IMAGE=node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072

FROM ${NODE_IMAGE} AS base
ENV CHECKPOINT_DISABLE=1 \
    NEXT_TELEMETRY_DISABLED=1
# OpenSSL: o schema engine do Prisma (migrações) é ligado dinamicamente à libssl.
# pnpm fixo (packageManager/engines); o Node 25+ não traz mais o Corepack.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.15.0 \
 && pnpm --version

# ---------------------------------------------------------------------------------------
FROM base AS build
WORKDIR /app
# O postinstall do @sl/api (prisma generate) precisa do schema e do prisma.config.ts, e o
# lockfile congelado reaplica as políticas do pnpm-workspace.yaml: copia o contexto inteiro.
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @sl/contracts build \
 && pnpm --filter @sl/api build \
 && pnpm --filter @sl/web build \
 && rm -rf apps/web/.next/cache

# ---------------------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
WORKDIR /app
# (ADR-0064) Reconhecimento de texto das fotos e dos PDFs escaneados, no próprio servidor. Desligado: só com
# INSTALL_OCR=true na montagem o programa entra na imagem, e só com DOCUMENT_OCR=tesseract a API o usa.
ARG INSTALL_OCR=false
RUN if [ "$INSTALL_OCR" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-por \
      && rm -rf /var/lib/apt/lists/*; \
    fi
# Monorepo compilado COM as devDependencies: o main.ts importa dotenv, e as migrações e o
# seed usam prisma e tsx. O código pertence ao root (somente leitura para os processos).
COPY --from=build /app /app
# Usuários dos processos (o container sobe como root só para o supervisor):
#   node  (uid 1000) — API e migrações;
#   slweb (uid 1001) — web, voltado para a internet, sem acesso ao ambiente da API.
RUN useradd --system --uid 1001 --user-group --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin slweb \
 && mkdir -p /app/apps/web/.next/cache \
 && chown -R slweb:slweb /app/apps/web/.next/cache \
 && sed -i 's/\r$//' /app/infra/production/*.sh \
 && setpriv --version
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=10s --start-period=90s --retries=5 \
  CMD ["node", "/app/infra/production/healthcheck.mjs"]
ENTRYPOINT ["/bin/bash", "/app/infra/production/start.sh"]
