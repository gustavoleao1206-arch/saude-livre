# T-0069 — Cadastro simplificado e contatos

## O que mudou

- Removidos `InitialConsents`, seu arquivo e os quatro testes exclusivos do cadastro com consentimentos iniciais. Removido também o ajuste de índices de consentimento ao excluir um responsável. Os testes e componentes de consentimentos da ficha permanecem.
- O título passou a “Endereço”, mantendo os campos opcionais. O rótulo passou a “E-mail”.
- `PersonFields` usa o novo `contact-fields.tsx`, com legenda “Contatos”, orientação conforme a idade e campos fixos Telefone, WhatsApp e E-mail, inclusive nos responsáveis novos.
- Removidos os controles de adicionar/remover telefone, a numeração dos telefones, os asteriscos e os checkboxes de WhatsApp.
- Os números conservam a máscara anterior e a ajuda “Com DDD, ou internacional com +”. Rótulos, ajuda e erros estão associados por IDs; erros usam `role="alert"`. O bloco usa `min-w-0` e uma coluna em telas pequenas.
- Atualizados os testes de telas e consulta de CPF; ampliado o teste “Cadastrar a mãe”, verificando nome preenchido, os três contatos, envio de `[]` sem números e posterior cadastro com WhatsApp.

## Decisões

- Os campos visuais são uma projeção de `phones`, sem acrescentar propriedades ao contrato 0.43.0. O componente aceita os prefixos raiz, `newGuardian.` e `guardians.N.newGuardian.`.
- Cada edição grava a lista com `shouldDirty`: vazios produzem `[]`; números com os mesmos dígitos produzem um item com WhatsApp; números diferentes produzem telefone sem WhatsApp seguido do WhatsApp, omitindo os vazios.
- O rascunho visual mantém os campos independentes durante a digitação, inclusive quando os dois valores convergem para um único item na lista.
- Abrir o cadastro não regrava números válidos. Um único WhatsApp aparece nos dois campos; dois WhatsApps aparecem na ordem original, sem modificar suas flags até a edição. Salvar sem mexer não altera a lista nem inclui `phones` no PATCH de outra informação.
- A exceção são os placeholders com `number: ""`: o próprio componente os elimina ao montar/receber os valores. Isso atende aos defaults existentes de `form.tsx`, `detail.tsx` e `mother-suggestion.tsx` sem alterar os dois últimos arquivos.
- O mapeamento dos índices acompanha a lista produzida: erros de `phones.N.number` aparecem no campo correspondente, inclusive WhatsApp sozinho no índice 0. Erros da lista continuam no resumo existente, incluindo a recusa da API para maior sem telefone/WhatsApp.
- O schema preenche `initialConsents: []` por padrão. O formulário remove essa propriedade do resultado validado antes de chamar `api.create`. Um teste verifica a ausência da propriedade nessa chamada. Há uma pendência na fachada HTTP, detalhada abaixo.
- Não houve alteração de fachada, mocks, contratos, consentimentos da ficha/CRM, segurança, dependências ou E2E. Sem commits e sem acesso à rede externa.

## Comandos e resultados

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0; geração de rotas e TypeScript. |
| `pnpm --filter @sl/web test` | Aprovado, saída 0: 179 arquivos e 3.147 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `pnpm --filter @sl/web exec vitest run tests/patients/contact-fields.test.tsx tests/patients/screens.test.tsx tests/patients/mother-suggestion.test.tsx` | Aprovado: 73 testes. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1. |
| `git diff --check` | Aprovado. |

As primeiras execuções apontaram ajustes nos testes: um teste residual de consentimento inicial, uso de `exact` em `getByRole`, expectativas sem a normalização E.164 do contrato e a assinatura de `dirtyFields` no formulário de teste. Corrigidos antes das verificações finais. A suíte completa emite avisos de `HTMLCanvasElement.getContext` no jsdom e da configuração do Vite, sem falhas.

Os 19 testes novos de contatos cobrem as conversões, números internacionais, exibição e preservação dos cadastros existentes, ordem invertida, os três prefixos, limpeza dos placeholders, erros nos índices 0 e 1, restauração e associações acessíveis. Os testes de integração cobrem ausência dos consentimentos no cadastro/chamada à fachada, títulos, recusa do maior sem contato e preservação dos dois WhatsApps no PATCH.

## Solicitações ao Claude

- **Omissão no HTTP:** `features/patients/data.ts`, no método `create`, chama novamente `parseInput(C.PatientCreateRequestSchema, input)` ao montar o corpo HTTP. Como o schema usa `.default([])` para `initialConsents`, essa fachada reintroduz a propriedade vazia, apesar de o formulário omiti-la. Para cumprir a ausência literal no pedido HTTP, ajustar a fachada para preservar a omissão quando o chamador não fornece o campo, mantendo o comportamento dos chamadores que fornecem consentimentos. Fachada e contratos estão fora do escopo; nenhum deles foi alterado. Acrescentar a verificação do corpo HTTP no teste sob sua responsabilidade.
- Atualizar os E2E que usam os controles antigos ou consentimentos iniciais e executar fora do sandbox. O servidor não pôde abrir a porta 3200.
- Revisar visualmente em 375 px e desktop: cadastro novo, edição, responsáveis e “Cadastrar a mãe”; conferir ausência de cortes/rolagem horizontal, foco e temas. A responsividade foi tratada no código, mas não houve validação visual em navegador.

Alterações deixadas na worktree para revisão e commit pelo Claude.

## Rodada 2 — Unidade do cadastro fora da identificação das pessoas

### O que mudou

- Removidos o cabeçalho e a célula “Unidade do cadastro” de “Todos os pacientes”, incluindo o rótulo da versão estreita. O carregamento agora acompanha as cinco colunas restantes. O filtro “Unidade do cadastro” permanece com o mesmo comportamento.
- Removida a unidade de `PersonList`, usada na busca e na escolha de responsável, incluindo o texto “Unidade não informada”. Removida também da janela “Provável duplicidade”.
- O cabeçalho do cadastro mostra somente a idade, sem unidade nem separador.
- Atualizado o teste da tabela para verificar as cinco colunas, a ausência da unidade e a presença do filtro. Acrescentados quatro casos para busca, escolha de responsável, unidade ausente e cabeçalho. Ampliado o teste de provável duplicidade para verificar que a unidade não aparece.
- Preservados os conteúdos da rodada 1. Na inspeção inicial desta rodada, `git status --short` estava vazio; os arquivos e o relatório já continham a rodada 1. Nenhum commit foi feito nesta execução.
- Fachada, mocks, contratos (0.43.0), E2E e dependências não foram alterados. O campo continua disponível na resposta da API. Sem acesso à rede externa.

### Comandos e resultados

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0; geração de rotas e TypeScript. |
| `pnpm --filter @sl/web test` | Aprovado, saída 0: 179 arquivos e 3.151 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `pnpm --filter @sl/web exec vitest run tests/patients/full-list.test.tsx tests/patients/screens.test.tsx` | Aprovado, saída 0: 2 arquivos e 82 testes. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1. |
| `git diff --check` | Aprovado. |

A suíte completa emitiu os avisos de `HTMLCanvasElement.getContext` no jsdom e de configuração do Vite, sem falhas. A remoção na versão estreita está coberta pela ausência da célula e de seu rótulo no DOM compartilhado; não houve inspeção visual em navegador.

### Solicitações ao Claude

- Executar os E2E fora do sandbox, que impediu a abertura da porta 3200. Não há solicitação de mudança de contrato ou fachada nesta rodada.

Alterações da rodada 2 deixadas na worktree para revisão e commit pelo Claude.
