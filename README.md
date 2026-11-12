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

O `pnpm setup` (arquivo `scripts/setup.sh`): verifica as ferramentas, cria o `.env` com **senhas aleatórias locais**, instala as dependências com o lockfile congelado, sobe o PostgreSQL 18 no Docker (porta 5433, só localhost), aplica migrações em `sl_dev` e `sl_test`, compila os contratos, semeia o catálogo de permissões, instala os hooks do Git e o navegador do Playwright. Depois, crie a rede com o [primeiro acesso](#primeiro-acesso).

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

## Testes E2E (Playwright)

O web sempre roda o caminho real de integração: `proxy.ts` (IP do cliente; área logada sem cookie de sessão → `/login`), cada página do grupo `(app)` validando a sessão com `GET /api/v1/me` no servidor (`requireSession()`), o repasse `/api/*` (route handler) e o cliente do navegador com CSRF. Muda só a API do outro lado:

| Modo | Comando | API | Specs |
|---|---|---|---|
| Com mocks (padrão) | `pnpm test:e2e` (ou `WEB_PORT=3203 pnpm --filter @sl/web test:e2e`) | **fictícia** (`apps/web/e2e/support/fake-api.ts`, sobe sozinha na porta `WEB_PORT + 1000`) | todos, menos `fluxo-real` e `admin-real` |
| De ponta a ponta | `pnpm test:e2e:fullstack` | **real** + banco `sl_dev` **zerado** e semeado com `admin:bootstrap --demo` | `e2e/fluxo-real.spec.ts` e, depois dele, `e2e/admin-real.spec.ts` |

- `pnpm test:e2e:fullstack` (`scripts/e2e-fullstack.sh`) apaga os dados de tenant do banco do `.env` (só aceita `*_dev`/`*_test`), roda `scripts/e2e-seed.sh` (catálogo + rede de demonstração, senha provisória num arquivo temporário 0600), sobe a API compilada (com `TRUST_PROXY=loopback`) e roda o Playwright com `E2E_FULLSTACK=1` e o web com `WEB_TRUSTED_PROXY_HOPS=1` — o teste faz o papel do proxy de borda, mandando o `X-Forwarded-For` de cada navegador, e confere o IP de cada um em "Sessões ativas". Portas padrão: web 3190 e API 3390 (`WEB_PORT=3203 E2E_API_PORT=3334 pnpm test:e2e:fullstack` para outras); precisam estar livres. Com `CI=1`, web em build de produção e API em `NODE_ENV=production` (cookies `__Host-`).
- Manualmente: `bash scripts/e2e-seed.sh /tmp/sl-admin.txt`, API no ar com `APP_ORIGIN=http://localhost:<WEB_PORT>` e então `E2E_FULLSTACK=1 E2E_CREDENTIALS_FILE=/tmp/sl-admin.txt API_INTERNAL_URL=http://127.0.0.1:<porta da API> WEB_PORT=<porta> pnpm --filter @sl/web test:e2e`. O fluxo troca a senha e cadastra o MFA: para repetir, semeie de novo.
- `admin-real.spec.ts` (projeto `fullstack-admin`, dependente do `fullstack`) continua com a conta do administrador que o `fluxo-real` preparou: a senha atual, o segredo TOTP e o último passo usado vão num arquivo 0600 ao lado do arquivo de credenciais (`<E2E_CREDENTIALS_FILE>.estado.json`, ou `E2E_STATE_FILE`; `e2e/support/fullstack-state.ts`). Cobre CNPJ e unidade, usuário de Recepção com a senha provisória exibida uma vez (primeiro acesso, menu sem Administração, `/usuarios` sem acesso), nova senha provisória e desativação, papel de unidade (permissões só de rede bloqueadas), configurações de segurança e a auditoria dessas ações.
- Localmente o Playwright reaproveita um servidor que já esteja na `WEB_PORT`: use uma porta livre para não testar contra um `pnpm dev` ligado a outra API. `API_INTERNAL_URL` e `WEB_TRUSTED_PROXY_HOPS` são lidos em execução (o `/api/*` é um route handler, não um rewrite gravado no build).
- Perfis de demonstração nos E2E com mocks: a API fictícia aceita o cookie de sessão `perfil-<admin|gerente|auditor|recepcao|aplicador>` (helper `useProfile` em `e2e/support/env.ts`). As rotas de administração da API fictícia (`e2e/support/fake-admin-api.ts`) usam o mock `src/mocks/admin/data.ts` com uma massa fictícia **por sessão**: cada teste que precisa de massa limpa abre a própria sessão (`useProfile`). O parâmetro `?profile=` da URL não vale mais. O cookie `falha-<forbidden|internal|limite>` faz o `GET /me` responder 403/500/429 (helper `useFailingSession`), e `GET /api/v1/e2e/echo` (só na API fictícia) mostra os cabeçalhos que chegaram à API.

## IP do cliente (borda → web → API)

A API identifica o cliente por `req.ip` (limites por IP, `sessions.ip`, `ipHint` da auditoria e de "Sessões ativas"), e todo o tráfego chega a ela vindo do web. Por isso o web informa à API **um único IP confiável** (`apps/web/src/lib/api/forwarding.ts`):

- `WEB_TRUSTED_PROXY_HOPS` (web): quantos proxies confiáveis há **na frente** do web. `0` (padrão) = acesso direto: o `proxy.ts` descarta o `X-Forwarded-For` do navegador e vale o IP do socket. `1` = um proxy de borda que **acrescenta** o IP do cliente ao `X-Forwarded-For` (Traefik/Coolify): vale a última entrada; o que o cliente escreveu à esquerda é descartado. Com valor > 0, o web não pode ser alcançável sem passar pela borda.
- `X-Real-IP` e `Forwarded` nunca seguem para a API; o `/api/*` e o `serverApi` (chamadas do servidor, como o `GET /me` das páginas) repassam o mesmo IP e o `User-Agent` do navegador.
- `TRUST_PROXY` (API): em quem a API confia para ler o `X-Forwarded-For` (`app.set('trust proxy', …)` do Express, validado em `apps/api/src/core/config/env.ts`; valor inválido impede a API de subir). Aceita:
  - `false` (padrão): nenhum proxy; vale o IP do socket — desenvolvimento com acesso direto;
  - número de saltos (`0` a `10`, ex.: `1`): confia nos N saltos mais próximos, **venham de onde vierem** — só é seguro se nada além do web alcança a API;
  - lista separada por vírgulas de `loopback`, `linklocal`, `uniquelocal`, IPs ou CIDRs (ex.: `loopback` ou `10.0.1.0/24`): confia só em quem conecta a partir delas — **o recomendado**, porque um cliente que chegasse à API por outro caminho não conseguiria escolher o próprio IP;
  - `true`: confia na cadeia inteira (`req.ip` passa a ser a entrada mais à esquerda, que o cliente escreve). Mantido por compatibilidade; **não use em produção**.

### Configuração de produção (Coolify/Traefik)

```
navegador ──► Traefik (borda do Coolify) ──► web (Next) ──► API (NestJS)
              acrescenta o IP do cliente      WEB_TRUSTED_PROXY_HOPS=1    TRUST_PROXY=loopback
              ao X-Forwarded-For              reduz o XFF a um único IP   (ou o IP/CIDR do web)
```

1. **Borda → web:** só o Traefik publica a porta do web (sem porta do container exposta no host). O web roda com `WEB_TRUSTED_PROXY_HOPS=1`: vale a última entrada do `X-Forwarded-For`, a que o Traefik grava; o que o cliente escreveu à esquerda é descartado.
2. **Web → API:** a API **não tem domínio nem rota no Traefik** e não publica porta; só o web a alcança, por `API_INTERNAL_URL`.
   - web e API no mesmo container/host: `API_HOST=127.0.0.1`, `API_INTERNAL_URL=http://127.0.0.1:3333` e `TRUST_PROXY=loopback`;
   - containers separados na rede interna do Coolify: `API_HOST=0.0.0.0` (só na rede interna), `API_INTERNAL_URL=http://<serviço-da-api>:3333` e `TRUST_PROXY` com o IP ou a sub-rede do container do web (ex.: `TRUST_PROXY=10.0.1.0/24`). `uniquelocal` também funciona se a rede for exclusiva dos dois; `TRUST_PROXY=1` só se nada além do web alcançar a API.
3. **Conferência após o deploy:** em "Meu perfil" → "Sessões ativas", a sessão atual mostra o início do IP público de quem acessou (não o do Traefik nem o do web). Com um IP errado, os limites por IP de toda a rede caem num balde só (ou ficam forjáveis).

Testes: `apps/api/src/core/config/env.test.ts` (valores aceitos e recusados) e `apps/api/test/http/trust-proxy.e2e.test.ts` (IP gravado na sessão e baldes do limite por IP: clientes diferentes atrás do web têm baldes separados; `X-Forwarded-For` forjado sem proxy confiável não separa baldes). O `pnpm test:e2e:fullstack` e a CI sobem a API com `TRUST_PROXY=loopback`.

## Primeiro acesso

Não há cadastro público. Com o banco migrado e vazio, um comando local cria a rede (tenant), o primeiro CNPJ, a primeira unidade, os 7 papéis do sistema e o **administrador da rede**:

```bash
pnpm --filter @sl/api admin:bootstrap          # pergunta os dados no terminal
pnpm --filter @sl/api admin:bootstrap --demo   # rede de DEMONSTRAÇÃO (dados fictícios: 2 CNPJs, 4 unidades no Nordeste)
pnpm --filter @sl/api admin:bootstrap --help   # todas as opções
```

- O nome padrão do administrador é **Luis Thiago Leão Amorim**; o e-mail é digitado na execução (não fica no repositório).
- O sistema gera uma **senha provisória**, exibida **uma única vez** no terminal (válida por 72 h). No primeiro acesso, a troca da senha e o cadastro do MFA (aplicativo autenticador) são obrigatórios.
- O comando recusa rodar se já existir uma rede (código de saída 2) e não grava nada nesse caso.
- Conecta com `DATABASE_MIGRATION_URL` (papel `sl_owner`). Para automação, use `--non-interactive` com as opções `--tenant-name`, `--cnpj`, `--corporate-name`, `--unit-name`, `--unit-code`, `--unit-city`, `--unit-uf`, `--admin-email` (ou as variáveis `SL_BOOTSTRAP_*` listadas no `--help`).
- **Fora de um terminal** (pipeline, CI, comando avulso no servidor) a senha **não** é impressa, porque a saída costuma ir para log: informe `--credentials-file <caminho>` (arquivo novo, permissão 0600, só com a senha e a validade; entregue a senha e apague o arquivo) ou, conscientemente, `--print-password` (imprime mesmo assim, com aviso). Sem uma das duas, o comando recusa antes de gravar qualquer coisa.
- O catálogo de permissões é semeado por `pnpm --filter @sl/api db:seed` (idempotente; o `pnpm setup`, a CI e o próprio bootstrap já o executam).

### Recuperação de acesso do administrador (lock-out)

Sem e-mail e com a regra do último administrador (ninguém pelo painel redefine o MFA dele), um administrador que perdeu o aplicativo autenticador e os códigos de recuperação, ou deixou a senha provisória vencer, só volta pelo comando local de recuperação:

```bash
pnpm --filter @sl/api admin:recover --email <e-mail>   # mostra a conta e pede confirmação
pnpm --filter @sl/api admin:recover --help             # todas as opções
```

- Numa única transação: gera **nova senha provisória** (72 h, troca obrigatória), **apaga o MFA** (o cadastro é refeito no próximo acesso), **revoga** todas as sessões e dispositivos confiáveis, reativa e desbloqueia a conta e garante o vínculo de rede no papel **Administrador da rede**, devolvendo a esse papel **todas as permissões padrão** dele que faltarem (só acrescenta; quem tem uma permissão na rede é quem consegue incluí-la num papel ou concedê-la). Uma conta que não era administradora **passa a ser**: confira a conta exibida antes de confirmar.
- Tudo vai para a auditoria, sem ator, com `changes.origin = "admin:recover"`.
- Conecta com `DATABASE_MIGRATION_URL` (papel `sl_owner`). Fora de um terminal exige `--yes` e, para a senha, `--credentials-file` ou `--print-password` (mesma regra do bootstrap). E-mail sem usuário sai com código 2, sem gravar nada.

## Git

- `main` estável · `develop` integração · `feature/claude-*` · `feature/codex-*` (worktrees em `../saude-livre-worktrees/`).
- Sincronize por GitHub: `git pull --rebase` antes de começar e `pnpm push` ao terminar (envia e garante a execução da CI; `pnpm push --watch` aguarda o resultado). Sem push forçado.
- **Nunca** versionar `.env`, bancos, dumps ou certificados (o `.gitignore`, o hook de pre-commit e o gitleaks bloqueiam).

## Dados e backup em desenvolvimento

- Use apenas **dados sintéticos**. Dados reais de pacientes não entram no ambiente de desenvolvimento.
- O banco local vive no volume Docker `saude-livre-crm_pgdata`; o código vive no GitHub. Para levar dados de desenvolvimento a outro computador: `pnpm db:backup` → copie o `.dump` por meio seguro → `pnpm db:restore` no destino.
- Perda do computador: o código está no GitHub; o banco de desenvolvimento é recriado com `pnpm setup` (+ restore do último backup, se necessário).
