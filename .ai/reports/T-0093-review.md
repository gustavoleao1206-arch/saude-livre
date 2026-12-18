# T-0093 — Parecer de revisão

**Tarefa:** aba "Transparência tributária – IBPT" da configuração fiscal (ADR-0049, etapa 2, contratos 0.63.0)
**Branch:** `feature/claude-fiscal-ibpt` · **Data:** 18/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop` (código em b83632ae, CI verde). Não publicada.

## 1. O que mudou

- `apps/web/src/features/fiscal/ibpt.tsx` (novo): situação da tabela, integração, ações, histórico e percentuais digitados.
- `settings.tsx`: a aba 7 sai do formulário único e passa a ter ações próprias. Os três percentuais digitados continuam no
  "Salvar" da configuração.
- `config-panels.tsx`: a aba 11 mostra as mudanças do IBPT, filtradas pelo CNPJ.
- API: a auditoria das cargas e da restauração usa o CNPJ em `entityId`, com a linha em `rateId`. Antes, o histórico da aba 11
  não conseguia separar matriz e filial. A branch ainda não foi integrada: nenhum registro antigo fica fora do padrão.
- Testes: `tests/fiscal/ibpt-screen.test.tsx` (18) e `e2e/fiscal-ibpt.spec.ts` (4).

## 2. Verificação executada (18/12/2026)

| Comando | Resultado |
|---|---|
| `vitest run` em `apps/web` | 226 arquivos, 3.845 testes, todos passando |
| `tests/fiscal/ibpt-screen.test.tsx`, 8 vezes seguidas | 18 de 18 em todas |
| `eslint` e `tsc` do web e da API; `prettier --check` | sem erro |
| `pnpm --filter @sl/web build` | concluído |
| `playwright test e2e/fiscal-ibpt.spec.ts` (com mocks) | 4 de 4: claro e escuro, 375 e 1280 px |
| `test/fiscal/fiscal-ibpt.e2e.test.ts` e `src/core/audit`, no `sl_test` | 20 de 20 |
| `src/modules/fiscal/ibpt` (unitários) | 19 de 19 |
| CI 50322566494 (a API, antes da tela) | verde nos 4 jobs |
| CI 50328911285 (e6a69c9b, com a tela) | verde nos 4 jobs |

**Depois de juntar a `develop` 68438d08 (contratos 0.62.0, busca no Ambiente Nacional), commit b83632ae:**

| Comando | Resultado |
|---|---|
| `pnpm check`: contratos, web e API no `sl_test` | 484, 3.868 e 2.012 testes passando (31 da API pulados) |
| `pnpm check`: formatação, lint, tipos, OpenAPI, segredos e dependências | sem erro |
| E2E no modo da CI (`CI=1`, build de produção) | 407 passaram, nenhum instável (50 pulados) |
| E2E no modo de desenvolvimento, dentro do `pnpm check --e2e` | **3 falharam**, 402 passaram |
| CI 50336551447 (b83632ae) | verde nos 4 jobs |

Os 3 que falharam no modo de desenvolvimento não passam por esta tela:
- **Dois do estoque** (`stock.spec.ts:329` e `:759`): o teste abre um menu logo depois da navegação, a tela redesenha, o menu
  fecha e o clique no item espera até o limite. Repetidos, falharam 1 vez em 10 nesta branch e **1 vez em 24 na `develop`
  pura** (68438d08). Já existia.
- **`sessao.spec.ts:46` no Firefox:** a recarga foi abortada uma vez (`NS_BINDING_ABORTED`). Não se repetiu em 3 rodadas.

- O `sl_test` tem as tabelas da frente ADR-0050, que esta branch não conhece, e a limpeza dos testes falhava por isso. Rodei
  com um `CASCADE` local e temporário em `test/support/db.ts`, já desfeito. Depois, tirei do banco só a migração do IBPT.
- **HawkScan: não rodou** (falta a chave `HAWK_API_KEY`).

## 3. Segurança e LGPD

- O token fica só no campo de senha, vazio ao abrir. Some ao salvar, no conflito e ao sair da aba. O E2E confere que ele
  não aparece na URL, no console nem no armazenamento do navegador.
- A autorização continua na API (`fiscal.settings.manage`, de rede). Nenhum arquivo sensível do web mudou.
- `rateId` entrou na lista de campos permitidos da auditoria: é um identificador interno.
- Nenhum dado pessoal, CNPJ real ou percentual real em código, teste ou mock.

## 4. Achados corrigidos na revisão

1. O aviso do resultado aparecia no topo da aba, longe do botão. No celular ficava fora da tela. Agora sai junto da ação.
2. Depois de um diálogo, o foco podia se perder, porque o botão que o abriu sai da tela. Agora vai para o aviso.
3. O interruptor saía redondo: `FiscalPage` (`shared.tsx`) dava altura mínima a todo botão. A T-0092 corrigiu na origem, para
   todos os interruptores, e o ajuste local desta aba saiu na junção com a `develop` 68438d08.

## 5. Fica para depois

- **Os dois testes do estoque** deviam esperar a tela assentar antes de abrir o menu. São de outra frente: não mexi.
- **O primeiro teste com a API real do IBPT** espera o token gratuito. Os status de erro, o formato das datas e as colunas do
  CSV ainda não têm confirmação do próprio IBPT.
