# T-0001 — Revisão técnica do Claude (rodada 1)

- **Data:** 06/11/2026
- **Entrega:** `feature/codex-T-0001-app-shell` (worktree `../saude-livre-worktrees/codex-T-0001`), execução `codex exec` de ~22 min (log `.ai/logs/T-0001-20261106T121709.jsonl`, fora do Git)
- **Parecer:** ⚠️ **CORREÇÕES SOLICITADAS** → prompt `.ai/prompts/codex/T-0001-r2.md`

## 1. Verificações executadas pelo Claude

| Verificação | Resultado |
|---|---|
| Scope guard | ✅ 75 arquivos, todos no escopo |
| Arquivos proibidos (proxy, security, api client, configs, package.json) | ✅ intocados |
| Lint / tipos | ✅ sem erros |
| Vitest | ✅ 72/72 |
| E2E Playwright (27 cenários, executado pelo Claude fora do sandbox) | ❌ **21 aprovados, 6 reprovados** |
| Prettier | ❌ 55 arquivos fora do padrão |
| `await connection()` + nonce no `ThemeProvider` | ✅ |
| Recursos externos / `process.env` no cliente / `dangerouslySetInnerHTML` novo | ✅ nenhum |
| Perfis `?profile=` e estados `?state=` desligados em produção; vitrine 404 em produção | ✅ |
| Mocks sem CPF completo; sessão/notificações validadas pelos esquemas de `@sl/contracts` | ✅ |
| Revisão visual (capturas 360–1440 px, claro/escuro) | ✅ boa qualidade; hierarquia, KPIs, gráficos e tabela adequados |

## 2. Achados

### Bloqueantes
1. **Contraste no tema escuro** — axe `color-contrast` (serious) em `/dev/design-system` nas 5 larguras: `Button variant="link"` (Pequeno/Médio/Grande) e links `.text-primary` usam navy sobre superfície escura.
2. **Drawer móvel não fecha com um Esc** (WCAG 2.1.1/2.1.2) — reproduzido no navegador: ao abrir o drawer, um Tooltip de item de menu abre junto; o primeiro Esc fecha só o tooltip e o drawer só fecha no segundo. Causa: `SidebarMenuButton` monta o `Tooltip` mesmo quando o conteúdo está `hidden` (modo móvel/expandido). O foco inicial também cai em um item "Em breve" (Pacotes).

### Importantes
3. **Campo CPF com `type="password"` + `autoComplete="new-password"`** — gerenciadores de senha oferecem salvar o CPF como senha (dado pessoal persistido fora do sistema — LGPD), leitores de tela anunciam "senha" e a pessoa que digita não consegue conferir o número. O mascaramento vale para listagens, busca e notificações; no campo de digitação, usar texto com máscara.
4. **Formatação** — rodar Prettier nos arquivos alterados (o CI executa `pnpm format:check`).

### Observações (não bloqueiam)
- Barras do gráfico em verde: aceitável; paleta de gráficos de marca pode ser refinada quando chegar a identidade oficial.
- Logo provisório e Inter provisória — aguardam material oficial.
- Capturas em `apps/web/e2e/__screenshots__/` são evidência de revisão e não serão versionadas (o Claude adicionou ao `.gitignore`).

## 3. Próximos passos
1. Checkpoint da entrega inicial na branch do Codex (commit `wip`, sem integrar).
2. Rodada 2 do Codex com os itens 1–4.
3. Nova revisão completa (E2E inclusive) → aprovação e merge em `develop`.

---

# Rodada 2 — revisão do Claude

- **Data:** 06/11/2026 · execução `codex exec` T-0001-r2 (log `.ai/logs/T-0001-r2-20261106T124513.jsonl`)
- **Parecer:** ✅ **APROVADO** para integração em `develop`

| Verificação | Resultado |
|---|---|
| Scope guard | ✅ 79 arquivos, todos no escopo |
| Lint / tipos | ✅ sem erros |
| Vitest | ✅ 82/82 (10 arquivos) |
| Prettier (repositório inteiro) | ✅ |
| E2E modo desenvolvimento (executado pelo Claude) | ✅ 28/28 — axe sem violações graves/críticas em `/dashboard` e `/dev/design-system` (360–1440 px, claro/escuro), drawer em 375 e 768 px, CSP, 404 |
| E2E modo produção (`CI=1`, build + start) | ✅ 27 aprovados, 1 pulado com motivo (controles de demonstração desligados em produção); vitrine exigida como 404 |
| Navegador (375 px, escuro) | ✅ drawer abre com foco em "Dashboard", sem tooltip, fecha com um Esc e devolve o foco ao gatilho |

## Itens da rodada 1
1. Contraste no escuro — ✅ token `--link` (navy 300 no escuro; 6,7–9,2:1), aplicado à variante `link` e aos links; pares cobertos em `tests/contrast.test.ts`.
2. Drawer/Esc — ✅ `SidebarMenuButton` não monta `Tooltip` no móvel/expandido; foco inicial no primeiro item disponível; teste de componente novo + E2E em 2 larguras.
3. CPF — ✅ `type="text"`, `inputMode="numeric"`, `autoComplete="off"`, máscara; listagens seguem mascaradas.
4. Formatação — ✅.

## Observações para tarefas futuras (não bloqueiam)
- Na vitrine, o cartão "Tema claro" exibido dentro do tema escuro herda as cores de badge do tema atual (amostra visual, sem impacto de acessibilidade).
- Sessão, unidades e notificações continuam mockadas; a troca pela API ocorre no Módulo 01 (Claude).
