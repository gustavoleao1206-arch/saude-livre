# T-0059 (antes T-M15) — Telas da Administração SaaS: escolha da rede no login, marca da rede, exportação e limites (M15)

> A tarefa T-M15 recebeu o número T-0059. Os contratos no `develop` estão na 0.34.0.

## 0. Leitura obrigatória
- `AGENTS.md`, que prevalece sobre este prompt.
- `.ai/architecture/M15-administracao-saas.md`, seções 3, 8.1 e 10.
- `.ai/decisions/ADR-0027-exportacao-da-rede.md`, `ADR-0028-email-por-rede-e-escolha-da-rede-no-login.md`,
  `ADR-0029-marca-por-rede.md` e `ADR-0031-limites-por-rede.md`.
- As fachadas do Claude: importe, não edite.
  - `apps/web/src/features/auth/data.ts`: `loginWithChoice` e `selectLoginTenant`.
  - `apps/web/src/features/admin/saas-data.ts`:
    - exportação: `listExports`, `requestExport`, `cancelExport`, `confirmExport`, `downloadExport` e
      `saveTenantExport`;
    - marca: `brand`, `updateBrand`, `uploadLogo`, `removeLogo` e `brandLogoProblem`;
    - limites: `limits`.
  - `apps/web/src/lib/api/public-brand.ts`: `publicBrand()`, para Server Component.
- `apps/web/node_modules/next/dist/docs/` antes de criar rotas (Next.js 16).

## 1. Identificação
Tarefa T-0059. Worktree `saude-livre-worktrees/codex-T-0059`, branch `feature/codex-T-0059-administracao-saas`, a partir
do `develop` do dia, que já tem o M15. Revisor: Claude.

## 2. Objetivo
Decisões do proprietário M15-1 a M15-4 (29/11/2026). A API está pronta. Faltam as telas de:
- escolha da rede no login;
- mensagem da rede suspensa;
- marca da rede (barra, impressos e login);
- configuração da marca;
- exportação completa da rede;
- aviso dos limites.

## 3. Telas

**Arquivos novos, e o mínimo nos que já existem:** mude só o trecho necessário, sem reorganizar nem reformatar o
resto.

### 3.1 Login (`features/auth/**`, `app/(auth)/login/**`)
- **Use `loginWithChoice`** no lugar de `login`. Com `status: "tenant_selection_required"`:
  - mostre "Escolha a rede" com os nomes de `tenants`, na ordem da API. São só as redes em que a senha conferiu;
  - ao escolher, chame `selectLoginTenant(id)` e siga `navigateAuthStatus(status)`;
  - a escolha vale 2 minutos. Com `auth.login_choice_expired`, volte ao e-mail e senha com a mensagem do problema;
  - nenhuma rede vem marcada.
- **Mensagens dos problemas, sem texto próprio:**
  - a rede suspensa (`auth.tenant_suspended`) e a conta desativada já vêm da API;
  - mostre a mensagem do problema em destaque, com `role="alert"`.
- **Marca do endereço:** a página (Server Component) chama `publicBrand()` e passa o resultado à tela.
  - Com `tenant`, mostre o logotipo (`<img src={logoUrl} alt="">` com o nome ao lado) ou só o nome.
  - Com `tenant: null`, a marca do produto de hoje.
  - "Ambiente de demonstração · dados fictícios" **só** com `demonstration: true`.

### 3.2 Barra lateral e impressos (`components/shell/**` e os impressos)
- O `BrandLogo` usa `session.brand`:
  - com `logoUrl`, mostre o logotipo com o nome da rede no `aria-label`;
  - sem ele, o nome. Sem `brand`, nos dados fictícios antigos, a marca de hoje;
  - o selo "Ambiente de demonstração" só com `session.demonstration !== false`.
- **Impressos** (o cartão de vacinas e os recibos): o cabeçalho mostra o logotipo e o nome de `session.brand`, no lugar
  da marca fixa.

### 3.3 Configurações > Marca da rede (`/configuracoes/marca`, só com `admin.settings.manage`)
- Nome de exibição: de 2 a 60 caracteres, ou vazio para voltar ao nome da rede, mostrado como dica.
- Logotipo:
  - prévia, "Trocar" (`<input type="file" accept="image/png,image/jpeg,image/webp">`) e "Remover" (com o
    `logo.sha256` mostrado: `removeLogo(sha256)`);
  - antes de enviar, `brandLogoProblem(file)`; a recusa da API é `brand.logo_invalid`;
  - mostre o tamanho e as dimensões gravados.
- Endereços (`domains`): só a lista, com a explicação "Cadastrados pela equipe da plataforma. No login por esses
  endereços aparece a marca da rede."
- Sem a permissão, a tela diz que é do Administrador da rede.
- Na auditoria (`features/admin/audit-changes.ts`), os rótulos de `settings.brand_updated` (`displayName`),
  `settings.brand_logo_updated` (`contentType`, `size`, `width`, `height` e `sha256`) e
  `settings.brand_logo_removed` (`sha256`).

### 3.4 Configurações > Exportação da rede (`/configuracoes/exportacao`, só com `admin.data.export`)
- Explique o processo:
  1. o Administrador pede;
  2. a equipe da plataforma gera em até 30 dias;
  3. pronta, fica 72 horas para baixar, até 5 vezes;
  4. a senha do ZIP chega por telefone ou pessoalmente, **nunca pelo sistema**;
  5. o arquivo abre no 7-Zip;
  6. depois de conferir, "Confirmar recebimento" tira o arquivo do servidor.
- "Pedir exportação completa": um diálogo de confirmação com o aviso "o arquivo terá dados pessoais e de saúde de
  todas as pessoas da rede". `tenant_export.already_open` mostra a mensagem do problema.
- A lista (`listExports`):
  - a situação (`TENANT_EXPORT_STATUS_LABELS`), quem pediu e quando, e o prazo (`expiresAt`);
  - enquanto pronta: o nome, o tamanho, as tabelas, as linhas e o SHA-256 (fonte monoespaçada, com "Copiar");
  - os downloads (`downloads` de `maxDownloads`).
- As ações:
  - "Baixar": `downloadExport` e depois `saveTenantExport`. O SHA-256 recebido (`sha256`) aparece ao lado do da lista;
  - "Confirmar recebimento": só depois de baixar. Com diálogo: "o arquivo sai do servidor e não pode ser baixado de
    novo";
  - "Cancelar".
- Na auditoria, os rótulos de `tenant_export.*`:
  - `expiresAt`;
  - `fileSize`, `tables`, `rows`, `sha256` e `expiresAt`;
  - `download` e `maxDownloads`;
  - `downloads`;
  - `previousStatus`.

### 3.5 Limites (telas de usuários e de unidades)
- Leia `limits()` ao abrir as listas de usuários e de unidades.
- Com `near`, um aviso discreto: "A rede usa 9 de 10 usuários ativos". Com `remaining === 0`, o aviso diz que criar ou
  reativar está bloqueado até liberar uma vaga ou falar com a equipe da plataforma.
- A recusa da API (`tenant.user_limit_reached`, `tenant.unit_limit_reached`) mostra a mensagem e o `detail`.
- Sem limite (`max: null`), nada aparece.

## 4. Regras
- Nenhum dado de paciente nas telas novas.
- O logotipo é sempre `<img>` da mesma origem, nunca SVG embutido.
- Acessibilidade WCAG 2.2 AA:
  - a escolha da rede é uma lista de botões ou de rádios com o nome da rede;
  - os diálogos prendem o foco e o devolvem;
  - o contraste é de 4,5:1 ou mais;
  - os erros e avisos são anunciados (`role="alert"` ou `aria-live`).
- Sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em pt-BR.

## 5. Testes de componente
- Troque as fachadas no próprio arquivo: `vi.mock("@/features/admin/saas-data", …)` e
  `vi.mock("@/features/auth/data", …)`.
- O mock de `@/mocks/auth/data` ganha `loginWithChoice` e `selectLoginTenant`.

Cubra:
- a escolha da rede: lista, escolha, vencida;
- a marca do endereço e o aviso de demonstração, com e sem;
- o `BrandLogo` com e sem logotipo;
- a configuração da marca: validação do arquivo, troca, remoção e endereços;
- a exportação, em cada situação: pedir, baixar, confirmar só depois de baixar, cancelar e o limite de downloads;
- os avisos dos limites;
- o axe nas telas novas, nos temas claro e escuro.

Os E2E são do Claude.

## 6. Arquivos
- **Permitidos e proibidos:** `.ai/scope/T-0059.json`.
- Sem dependência nova e sem `git commit`.

## 7. Comandos
```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

## 8. Relatório (`.ai/handoffs/T-0059-codex.md`)
- O que mudou.
- Os arquivos.
- Os comandos, com a saída resumida.
- O que ficou de fora.
- "Solicitações ao Claude".
