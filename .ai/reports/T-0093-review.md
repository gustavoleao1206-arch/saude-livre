# T-0093 — Parecer de revisão

**Tarefa:** aba "Transparência tributária – IBPT" da configuração fiscal (ADR-0049, etapa 2, contratos 0.63.0)
**Branch:** `feature/claude-fiscal-ibpt` · **Data:** 18/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop` quando a CI desta branch ficar verde. Não publicada.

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
3. O interruptor saía redondo: `FiscalPage` (`shared.tsx`) dá altura mínima a todo botão. Corrigido só nesta aba.

## 5. Fica para depois

- **Os outros interruptores da configuração fiscal** devem ter a mesma distorção do item 3. A correção é em `shared.tsx`,
  reservado pela T-0092.
- **O primeiro teste com a API real do IBPT** espera o token gratuito. Os status de erro, o formato das datas e as colunas do
  CSV ainda não têm confirmação do próprio IBPT.
