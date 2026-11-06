# T-0003 — Telas de administração (M01)

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md` — regras e limites. Em caso de conflito, o AGENTS.md prevalece.
2. `.ai/scope/T-0003.json` — **escopo desta tarefa**. Outra tarefa do Codex (T-0002, autenticação) roda **ao mesmo tempo** em outra worktree. Os seus caminhos são restritos e o scope guard reprova qualquer arquivo fora deles.
3. `.ai/architecture/M01-nucleo-administrativo.md` — regras de negócio aprovadas. Leia com atenção:
   - 2.3 (papéis);
   - 2.4 (regras);
   - 3.6 (contenção: quem pode gerenciar quem, `networkOnly`, último administrador, ninguém edita os próprios vínculos);
   - 4.3 (rotas de administração).
4. `.ai/contracts/CHANGELOG.md`, entrada 0.2.0 — mapa rota → permissão → esquema.
5. Contratos em `packages/contracts/src/` (SOMENTE LEITURA): `organization.ts`, `br.ts`, `identity.ts`, `access.ts`, `permissions.ts`, `lookups.ts`, `audit.ts`, `settings.ts`, `problems.ts`, `session.ts`, `common.ts`.
6. `apps/web/src/lib/api/problem.ts` (do Claude, só importar): `ProblemError`, `problemFromCode`, `problemMessage`, `problemFieldErrors`.
7. A entrega da T-0001: reutilize, **sem editá-los**, `src/components/ui`, `src/components/ds` (DataTable, FormField, StatusBadge, EmptyState, ErrorState, PageHeader, Pagination) e `src/components/shell`.
8. Documentação do Next.js 16 em `apps/web/node_modules/next/dist/docs/` (rotas dinâmicas `[id]`, route groups).

## 1. Identificação

- Tarefa: **T-0003**
- Worktree: `../saude-livre-worktrees/codex-T-0003` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0003-administracao` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.** Deixe as alterações na worktree.

## 2. Objetivo

Construir as telas de administração da rede:
- CNPJs e unidades;
- usuários e vínculos;
- papéis e permissões;
- auditoria;
- configurações de segurança.

Todas usam os contratos 0.2.0 e uma **camada de dados mockada** que o Claude vai trocar pela API real.

**Decisão do proprietário:** não há e-mail. O administrador cria o usuário no painel e o sistema gera uma **senha provisória**, exibida **uma única vez** e válida por 72 h. O administrador a entrega pessoalmente. O mesmo vale para "Redefinir senha".

## 3. Camada de dados (obrigatória)

Crie `src/features/admin/data.ts` com funções `async` tipadas pelos contratos. Elas cobrem **todas** as rotas de administração do mapa: legal-entities, units, users (com reset-password, reset-mfa, deactivate, reactivate e memberships), roles, permissions, lookups (`assignable-roles` e `users`), audit-events e settings/security.

Regras da camada:
- Os mocks ficam em memória, em `src/mocks/admin/`, com latência de 200 a 400 ms e paginação por cursor real (`nextCursor`).
- Erros são lançados como `ProblemError(problemFromCode(...))`.
- **Nenhum componente chama `fetch` diretamente.**

O mock deve aplicar as regras de negócio. Documente-as em `src/mocks/admin/README.md`:

**Organização**
- CNPJ duplicado → `organization.cnpj_duplicate`.
- Código de unidade duplicado → `organization.unit_code_duplicate`.
- Unidade em CNPJ inativo → `organization.legal_entity_inactive`.

**Usuários**
- E-mail duplicado → `identity.email_duplicate`.
- Desativar o último administrador → `access.last_admin`.
- Editar os próprios vínculos → `access.cannot_edit_own_memberships`.
- Gerente gerenciando alguém mais privilegiado → `access.cannot_manage_target`.

**Papéis**
- Papel de unidade com permissão `networkOnly` → `access.network_only_permission` (o esquema já valida na criação).
- Excluir papel em uso → `role.in_use`.
- Renomear papel do sistema → `role.system_immutable`.

**Massa de dados**
- Dados fictícios, com pelo menos 2 CNPJs (um deles alfanumérico válido; use `isValidCnpj` para gerar ou validar) e 5 unidades no Nordeste.
- Cerca de 25 usuários com papéis variados.
- Os 7 papéis do sistema da seção 2.3.
- Cerca de 60 eventos de auditoria.

## 4. Telas (dentro do App Shell)

| Rota | Conteúdo |
|---|---|
| `/unidades` | Abas **Unidades** e **Pessoas jurídicas (CNPJ)**. DataTable com filtros: situação, busca e CNPJ (para unidades). Inclui "Carregar mais"/próxima página pelo cursor. Criar e editar em Sheet, desativar e reativar com confirmação. A máscara de CNPJ aceita o formato alfanumérico e a exibição usa `formatCnpj`. UF e fuso vêm de selects com `UF_CODES`/`BR_TIMEZONES`. CNES é opcional. O CNPJ não é editável depois de criado, assim como o CNPJ de uma unidade. |
| `/usuarios` | Lista com filtros (situação, unidade, papel, busca) e selos: Ativo, Desativado, Troca de senha pendente, MFA ativo/pendente/obrigatório, Bloqueado até. **Novo usuário** (Sheet) pede nome, e-mail e vínculos (editor abaixo). Ao concluir, abre um **Dialog com a senha provisória**: texto grande e legível, botão copiar, validade, o aviso "Esta senha não será exibida novamente. Entregue-a pessoalmente ao usuário." e a confirmação "Anotei a senha" para fechar. |
| `/usuarios/[id]` | Detalhe com dados (editar nome e e-mail; avisar que mudar o e-mail encerra as sessões do usuário), editor de vínculos (PUT) e ações: Redefinir senha (mesmo Dialog de senha provisória), Redefinir MFA, Desativar/Reativar. Todas com confirmação e mensagem de erro pelo catálogo. |
| `/papeis` | Lista de papéis: nome, escopo, selo "Exige MFA" (`requiresMfa`), nº de membros e "Sistema". Criar e editar em uma página ou Sheet, com matriz de permissões agrupada por módulo. As permissões `networkOnly` ficam **desabilitadas** com explicação quando o escopo é unidade. Papel do sistema: nome bloqueado. Excluir só papel personalizado sem membros. |
| `/auditoria` | Lista cronológica com filtros: ação (select com `AUDIT_ACTION_LABELS`), resultado, autor (busca via lookups/users), unidade, tipo de entidade e período (de/até, no máximo 366 dias, validado pelo esquema). Abre um detalhe em drawer com `changes` (já mascarado), `ipHint` e `requestId`. Paginação por cursor. |
| `/configuracoes` | Formulário de segurança: inatividade da sessão (min), duração máxima (h) e "Pedir o MFA de novo após X horas sem uso". As validações cruzadas vêm do esquema. |

**Editor de vínculos** (componente em `src/features/admin/components/`):
- uma linha por vínculo, com papel (via `lookups/assignable-roles`, já filtrado pelo que o operador pode conceder) e unidade;
- se o papel for de rede, a unidade fica oculta e o vínculo vale como "Todas as unidades";
- as unidades disponíveis vêm do `SessionContext`;
- é possível adicionar e remover vínculos, e a duplicidade é impedida pelo esquema.

**Navegação:** em `src/config/navigation.ts`, acrescente ao grupo Administração os itens "Papéis e permissões" (`/papeis`, `admin.roles.manage`) e "Auditoria" (`/auditoria`, `admin.audit.read`), e deixe Unidades, Usuários e Configurações como `available`.

**Perfis de mock:** em `src/mocks/session.ts`, acrescente os perfis `gerente` e `auditor` (selecionáveis por `?profile=` fora de produção) conforme a seção 2.3. Atualize o `mocks.test.ts`.

**Sem permissão:** cada página checa `session.permissions` e mostra um estado "Você não tem acesso a esta área" (é UX, não segurança).

## 5. UX, acessibilidade e LGPD

- Siga a identidade e os componentes da T-0001, nos temas claro e escuro.
- **WCAG 2.2 AA:** tabelas com cabeçalhos corretos, foco gerenciado em Sheets e Dialogs, erros anunciados e contraste de pelo menos 4,5:1.
- A senha provisória nunca vai para o console, para storage nem para a URL. Ela sai do estado quando o Dialog fecha.
- Formulários com React Hook Form, `zodResolver` e os esquemas dos contratos. Erros da API chegam aos campos por `problemFieldErrors`.

## 6. Arquivos PERMITIDOS e PROIBIDOS

**Permitidos:** exatamente os listados em `.ai/scope/T-0003.json`:
- as rotas `(app)/unidades`, `usuarios`, `papeis`, `auditoria` e `configuracoes`;
- `src/features/admin/**` e `src/mocks/admin/**`;
- `src/mocks/session.ts`, `src/mocks/mocks.test.ts` e `src/config/navigation.ts`;
- `e2e/admin*.spec.ts`, `tests/admin/**` e o seu relatório.

**Proibidos:** todo o resto. Em especial:
- `src/components/**` (peça mudanças no design system pelo relatório);
- tudo da T-0002 (`features/auth`, `features/profile`, `mocks/auth`, `(auth)`, `login`, `meu-perfil`);
- os arquivos do Claude;
- `packages/**` e `apps/api/**`.

Sem dependências novas, sem rede e sem commits.

## 7. Critérios de aceite

1. As 6 telas funcionam com o mock, nos temas claro e escuro, em 375, 768 e 1440 px, sem rolagem horizontal da página.
2. As regras da seção 3 produzem os erros certos nas telas.
3. A senha provisória aparece uma única vez, com confirmação, tanto na criação quanto na redefinição.
4. A matriz de permissões bloqueia `networkOnly` em papel de unidade.
5. Os filtros e a paginação por cursor funcionam em usuários e na auditoria.
6. Os menus "Papéis e permissões" e "Auditoria" aparecem só para quem tem a permissão. Os perfis `gerente` e `auditor` funcionam.
7. Nenhum componente chama `fetch`.
8. Lint, tipos e testes verdes, e zero violações axe "serious" ou "critical" nas 6 telas.
9. O scope guard aprova.

## 8. Testes obrigatórios

Execute e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
WEB_PORT=3201 pnpm --filter @sl/web test:e2e   # porta 3201 (a T-0002 usa a 3200); se o sandbox bloquear, registre
```

**Vitest:**
- editor de vínculos (papel de rede sem unidade, sem duplicidade);
- Dialog da senha provisória (exibe uma vez e exige confirmação);
- matriz de permissões (`networkOnly` desabilitada no escopo de unidade);
- cada regra da seção 3 aparecendo na tela;
- filtros da auditoria (período máximo).

**Playwright:** `e2e/admin.spec.ts` cobrindo:
- criar CNPJ e unidade;
- criar usuário e ver a senha provisória;
- editar vínculos;
- criar papel;
- filtrar a auditoria;
- axe nas 6 telas, em 375 e 1440 px.

## 9. Relatório — `.ai/handoffs/T-0003-codex.md`

1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Telas e componentes (tabela)
4. Decisões de UX e justificativas
5. Resultado de cada comando da seção 8 (comando | resultado | nº de testes)
6. Desvios do escopo e o motivo
7. Pendências e limitações
8. Solicitações ao Claude (design system, contratos, dependências)
9. Riscos percebidos (segurança, LGPD, acessibilidade)
