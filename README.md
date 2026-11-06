# SAÚDE LIVRE CRM

Sistema de gestão das clínicas Saúde Livre (rede multiunidade de vacinação). Repositório privado — fonte oficial do código.

- Arquitetura: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Roadmap: [`ROADMAP.md`](ROADMAP.md) · Status: [`DEVELOPMENT_STATUS.md`](DEVELOPMENT_STATUS.md)
- Regras dos agentes: [`CLAUDE.md`](CLAUDE.md) (gestão/arquitetura) e [`AGENTS.md`](AGENTS.md) (Codex, frontend)

## Pré-requisitos

| Ferramenta | Versão | Instalação (macOS) |
|---|---|---|
| Node.js | 26 LTS (`.nvmrc`) | `brew install node` |
| pnpm | 12.15 | `npm install -g pnpm@12.15.0` |
| Docker Desktop | atual | <https://www.docker.com/products/docker-desktop/> |
| Git + GitHub CLI | atual | `brew install git gh` |
| gitleaks | 8.x | `brew install gitleaks` |

Opcional: Codex Desktop (CLI embutida em `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`).

## Instalação em um computador novo

```bash
gh repo clone <dono>/saude-livre-crm
cd saude-livre-crm
pnpm setup
```

O `pnpm setup` (arquivo `scripts/setup.sh`): verifica as ferramentas, cria o `.env` com **senhas aleatórias locais**, instala as dependências com o lockfile congelado, sobe o PostgreSQL 18 no Docker (porta 5433, só localhost), aplica migrações em `sl_dev` e `sl_test`, compila os contratos, instala os hooks do Git e o navegador do Playwright.

## Uso diário

```bash
pnpm dev            # web http://localhost:3100 · API http://localhost:3333/api/v1/health
pnpm check          # formatação, lint, tipos, testes, contratos, scope guard, segredos, audit
pnpm check --e2e    # idem + E2E (Playwright, com acessibilidade)
pnpm db:up | db:down
pnpm db:backup      # backup de sl_dev em ~/Backups/saude-livre-crm (fora do Git)
pnpm db:restore <arquivo.dump>
```

Documento OpenAPI (somente fora de produção): <http://localhost:3333/api/openapi.json>.

## Git

- `main` estável · `develop` integração · `feature/claude-*` · `feature/codex-*` (worktrees em `../saude-livre-worktrees/`).
- Sincronize por GitHub: `git pull --rebase` antes de começar e `pnpm push` ao terminar (envia e garante a execução da CI; `pnpm push --watch` aguarda o resultado). Sem push forçado.
- **Nunca** versionar `.env`, bancos, dumps ou certificados (o `.gitignore`, o hook de pre-commit e o gitleaks bloqueiam).

## Dados e backup em desenvolvimento

- Use apenas **dados sintéticos**. Dados reais de pacientes não entram no ambiente de desenvolvimento.
- O banco local vive no volume Docker `saude-livre-crm_pgdata`; o código vive no GitHub. Para levar dados de desenvolvimento a outro computador: `pnpm db:backup` → copie o `.dump` por meio seguro → `pnpm db:restore` no destino.
- Perda do computador: o código está no GitHub; o banco de desenvolvimento é recriado com `pnpm setup` (+ restore do último backup, se necessário).
