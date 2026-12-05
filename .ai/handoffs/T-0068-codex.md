# T-0068 — Mães como responsáveis legais

## O que mudou

- Cartão “Mães como responsáveis legais” depois dos cartões de planilha em `ImportsContent`, mantendo a restrição de acesso de rede existente. Consulta somente ao clicar em “Conferir”.
- Prévia com todas as contagens, números em pt-BR, horário no fuso da unidade ativa, destaque para os vínculos possíveis e estado de zero resultados. Nenhum nome, CPF ou telefone no cartão.
- Confirmação antes da aplicação, bloqueio de clique duplo, andamento e sucesso anunciados, tratamento dos erros pelo catálogo e recarga automática após `patient.mother_links_changed`. O sucesso usa a prévia retornada e permite continuar com o próximo lote.
- Sugestão acima da lista de responsáveis, somente com `patients.write`. Trata os cinco resultados: confirmar o vínculo da mãe encontrada, completar a data de nascimento, cadastrar a mãe, escolher entre homônimas ou abrir o vínculo habitual.
- A mãe encontrada mostra nome, idade e CPF mascarado, com link para a ficha. A ligação passa pela confirmação e recarrega o cadastro pelo `done` existente.
- `LinkGuardianForm` aceita valores iniciais opcionais. “Cadastrar a mãe” mantém o formulário e a conferência de duplicidade existentes, com nome, parentesco e vínculos preenchidos.
- O fluxo de aplicação oferece o link para a ficha quando o menor não possui responsável ativo.
- Testes novos para o cartão e as sugestões; testes de tela de importação e aplicação atualizados.

## Decisões

- As regras de elegibilidade permanecem na fachada/API. A interface consome `MotherLinkPreview` e `motherSuggestion` do contrato 0.43.0, conforme ADR-0040.
- Cada nova confirmação do cartão recebe uma chave de idempotência. “Tentar de novo” dentro da mesma confirmação preserva a chave e o `expectedLinkable` apresentado. Após sucesso ou mudança dos números, a próxima operação exige nova confirmação.
- A sugestão individual também abre um diálogo antes da gravação, com informação de que o vínculo será legal e financeiro. Os diálogos bloqueiam o fechamento durante o envio e restauram o foco ao fechar; quando a ação do cartão fica indisponível, o foco retorna a “Conferir”.
- A busca compartilhada e `GuardianFields` não oferecem parâmetros para busca/modo inicial e estão fora do escopo desta tarefa. Para homônimas, `LinkGuardianForm`, dentro de `detail.tsx`, abre uma busca de pessoa cadastrada com o nome preenchido, usando `api.search`, `PersonList` e `RelationshipFields` existentes. A gravação continua pelo mesmo fluxo do formulário. Sem valores iniciais, o comportamento anterior permanece.
- Nomes ficam somente no estado da interface. Links contêm apenas o identificador do cadastro. Nenhum console, storage, dependência nova ou alteração em fachada, mocks, contratos, segurança ou E2E.
- Quebra de texto, botões longos com múltiplas linhas e diálogos com altura limitada foram aplicados às novas interfaces. A revisão visual real em 375 px permanece pendente, sem alegação de validação visual.

## Verificação

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0; geração de rotas e TypeScript. |
| `pnpm --filter @sl/web test` | Aprovado: 178 arquivos, 3.129 testes, saída 0. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `pnpm --filter @sl/web test tests/admin/imports/mother-links.test.tsx tests/patients/mother-suggestion.test.tsx` | Aprovado: 15 testes novos. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes de executar testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1. |
| `git diff --check` | Aprovado. |

As primeiras execuções identificaram seletores de testes incompatíveis com o rótulo existente “Nome civil”, a separação textual do `dl` e a opção `exact` não suportada em `getByRole`. Foram corrigidos antes da execução completa acima. A suíte completa emite avisos existentes de `HTMLCanvasElement.getContext` no jsdom e de configuração do Vite, sem falhas.

A cobertura inclui as sete contagens sem nomes, consulta manual, zero resultados, confirmação e foco, atualização da prévia, mudança concorrente sem novos vínculos, reutilização de chave após falha de rede, bloqueio de envio duplo, novo lote com chave nova, itens pulados e falha de conferência. Na ficha, cobre os cinco resultados, CPF mascarado, confirmação, desaparecimento da sugestão após ligar, formulário preenchido, escolha de homônima, ausência de permissão, adulto e menor já com responsável.

## Solicitações ao Claude

- Executar/complementar E2E fora do sandbox; o servidor local não pôde abrir a porta 3200. Nenhum arquivo de E2E foi alterado.
- Revisar visualmente em 375 px e desktop, incluindo diálogos, nomes longos, foco, temas e ausência de rolagem horizontal.
- Revisar a busca inicial de homônimas implementada no arquivo permitido; uma futura generalização dos parâmetros de `GuardianFields`/`PatientSearch` pode reaproveitá-la em outras telas.

Alterações deixadas na worktree, sem commits.
