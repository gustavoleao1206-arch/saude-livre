# T-0086 — Consulta de CPF só com o CPF

Alterações na worktree, sem commits, rede externa ou dependências novas. A consulta e o tratamento de conflitos foram implementados. A entrega tem uma pendência funcional no bloqueio do envio sem nascimento, detalhada abaixo; a suíte não está totalmente aprovada.

## Alterações por arquivo

- `apps/web/src/features/patients/cpf-lookup.tsx`: valida e envia somente `{ cpf }` com `PatientCpfLookupRequestSchema`; acrescenta a ajuda solicitada; conserva CPF e nascimento nessa ordem e a obrigatoriedade visual existente. Preenche nome civil, nascimento e nome social quando não há conflito, ignorando respostas nulas. Compara valores aparados e apresenta somente os campos conflitantes no `PatientDialog`, com datas por `formatDate`. As ações manter, usar e fechar anunciam o resultado em `role="status"`. Atualiza a mensagem de CPF não encontrado e preserva erros do catálogo, aviso de situação e identificação da simulação. Alterar nascimento não invalida a consulta; CPF, ausência de CPF, documento estrangeiro e reset continuam invalidando resultado, diálogo e respostas atrasadas.
- `apps/web/tests/patients/cpf-lookup.test.tsx`: atualiza o resultado tipado para contratos 0.56.0, acrescenta o spy de criação e reescreve a cobertura em 28 casos. Inclui envio exato sem data, preenchimento pela API fictícia, valores nulos, conflitos de nome/data/social, teclado, Escape/Fechar, foco de retorno, comparação sem espaços nas pontas, erro do fornecedor, limite de uso, não encontrado, invalidação, alterações durante consulta, menor/estrangeiro e o teste de não chamar `create` sem nascimento. Este último permanece falhando, sem ocultar a divergência de contrato.
- `.ai/handoffs/T-0086-codex.md`: este relatório.

Não foi necessário alterar `form.tsx`, `fields.tsx` ou os testes de telas de pacientes/agendamentos. Fachadas, mocks compartilhados, contratos, componentes UI, bibliotecas e E2E não foram editados.

## Decisões de interface

- Campos sem conflito são preenchidos imediatamente, mesmo quando outro campo abre o diálogo. Manter ou fechar preserva os valores digitados conflitantes; usar substitui todos os conflitos da consulta.
- O diálogo tem título e descrição acessíveis, nomes de botões distintos, comparação em pt-BR, quebra de texto e ações com altura mínima de 44 px. Mantida a hierarquia h2/h3 para cadastro na página ou embutido na agenda.
- O foco inicial fica em “Manter o que digitei”. Ao fechar, volta ao botão da consulta, inclusive se a pessoa estava editando a data enquanto aguardava a resposta. A restauração específica roda depois da restauração padrão do `PatientDialog`.
- Mensagens em `role="status"`/`role="alert"`; mantidos o botão de carregamento, o bloqueio de repetição e a proteção contra resposta de CPF antigo.
- A data permanece editável e sinalizada como obrigatória nos mesmos contextos. Não foram modificadas as regras de salvar.
- Não foram adicionados logs, persistência ou dados pessoais em URL. Os dados dos testes são fictícios.

## Verificações

Lidos `AGENTS.md`, `apps/web/AGENTS.md`, os dois arquivos de escopo, ADR-0046 e o bloco de consulta de CPF do contrato. Lidos os guias locais do Next.js 16 sobre Server/Client Components e Vitest antes da implementação.

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado na execução final. |
| `pnpm --filter @sl/web typecheck` | Aprovado na execução final, inclusive o campo `birthDate` do resultado. |
| `pnpm --filter @sl/web test tests/patients/cpf-lookup.test.tsx` | 27 aprovados, 1 falha: ausência de data ainda chega a `create`. |
| `pnpm --filter @sl/web test` | Execução final: 208 arquivos aprovados, 2 com falha; 3.621 testes aprovados e 2 falhas (3.623 no total). Os testes de telas de pacientes e agendamentos passaram sem alterações. |
| `pnpm --filter @sl/web test tests/stock/attachments-files.test.tsx` | 4 aprovados, 1 falha; confirma isoladamente o problema fora do escopo. |
| `pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"` | Aprovado. |
| `git diff --check` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3200`. |

Vitest emite avisos existentes sobre `vite-tsconfig-paths` e canvas ausente no JSDOM. Nenhuma dependência foi instalada para suprimi-los.

## Solicitações ao Claude / pendências

1. **Bloqueio antes de `create` sem data:** ao contrário da premissa da tarefa, `packages/contracts/src/patients.ts:287` declara `birthDate: BirthDateSchema.nullable().optional()` e o `PatientCreateRequestSchema` não exige nascimento do paciente em `checkPerson`. `form.tsx` bloqueia explicitamente a falta de nascimento apenas para o papel responsável. O mock recusa a falta do nascimento do paciente em `src/mocks/patients/data.ts:269`, depois de entrar em `create`, devolvendo “Informe a data de nascimento”. Assim, o campo recebe o erro, mas já ocorreram `duplicateCheck` e `create`, contrariando o teste solicitado. Mantido o teste de regressão falhando e preservados contrato/fachada/mock. Foi solicitada na conversa autorização para bloquear antes do envio em `form.tsx`, reutilizando a mensagem existente, pois a tarefa também determina “Não crie regra nova de validação” e “Nada muda nas regras para salvar”. Até esta revisão não houve resposta. Alternativamente, o Claude pode corrigir a exigência no contrato, sob sua responsabilidade.
2. **Falha de estoque, reproduzida isoladamente:** `tests/stock/attachments-files.test.tsx`, caso “limite de cinco impede escolher e não mostra envio para leitor”. O segundo `resetSuppliesStore()` limpa `suppliesMockControls.now`; o novo `setup(false)` reutiliza `disposedOn: "2026-12-11"`, mas os movimentos passam a ser gerados na data corrente. `stock-sanitary.ts:504` recusa o descarte anterior ao movimento. Arquivos fora do escopo, não alterados.
3. **E2E e revisão visual:** executar fora da restrição de bind; conferir página de cadastro e cadastro embutido na agenda/encaixe, diálogo de conflitos, foco, data obrigatória e ausência de rolagem lateral a 375 px. JSDOM comprovou comportamento e foco, mas não geometria/contraste em navegador. Não há aprovação de E2E nem revisão visual nesta entrega.
4. A fachada e a API fictícia de consulta de CPF responderam conforme 0.56.0; nenhuma alteração nelas foi necessária para consultar e preencher os dados. A pendência de validação do cadastro está descrita no item 1.
