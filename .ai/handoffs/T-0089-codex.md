# T-0089 — Consulta de CPF: sexo e e-mail

## Alterações por arquivo

- `apps/web/src/features/patients/cpf-lookup.tsx`: inclui sexo no preenchimento e nos conflitos, usando `PATIENT_SEX_LABELS` dos contratos. Generaliza `mergePhones` e `phonesDeferred` para `mergeContacts` e `contactsDeferred`, incluindo e-mail na decisão de idade já existente. Compara e-mail com `trim().toLowerCase()`, preserva valores equivalentes e ignora respostas nulas. Atualiza ajuda, lista de preenchidos e avisos de conferência e de contatos do menor.
- `apps/web/tests/patients/cpf-lookup.test.tsx`: atualiza os objetos tipados para 0.59.0 e as mensagens; cobre sexo vazio, igual, diferente, não informado e nulo; e-mail vazio, equivalente, diferente e nulo; prefixo 001; menores e adiamento dos contatos; ordem dos conflitos; resposta atrasada; cadastro embutido e envio dos novos campos.
- `.ai/handoffs/T-0089-codex.md`: este relatório.

## Decisões de interface

- Sexo é dado cadastral para qualquer idade. O diálogo apresenta os rótulos dos contratos e respeita ambas as escolhas, inclusive quando foi selecionado “Não informado”.
- E-mail segue a mesma decisão dos telefones: a data que permanece no formulário determina o preenchimento; contatos são adiados quando há conflito entre datas e uma delas é de menor. Contatos digitados de menor são preservados.
- Ordem do diálogo: nome civil, nome social, nascimento, sexo, mãe, telefone, WhatsApp, e-mail e endereço. A lista da mensagem segue a ordem solicitada e usa `Intl.ListFormat`.
- Preservados título e descrição acessíveis, mensagens em `role="status"`, navegação por teclado, restauração do foco no botão e `min-w-0` / `overflow-wrap:anywhere` para textos longos no diálogo.
- O teste de e-mail com espaços observa diretamente o estado do React Hook Form: o elemento nativo `input[type=email]` remove esses espaços no DOM. Nenhuma validação ou regra de salvamento foi alterada.

## Verificações

- `pnpm --filter @sl/web lint`: aprovado, saída 0.
- `pnpm --filter @sl/web typecheck`: aprovado, saída 0, incluindo geração dos tipos de rotas.
- `pnpm --filter @sl/web test`: aprovado, saída 0; 212 arquivos e 3.691 testes passaram. Os testes de telas de pacientes e agenda não exigiram ajustes. A suíte emitiu avisos de `HTMLCanvasElement.getContext` não implementado no jsdom e da resolução de caminhos do Vite, sem falhas.
- `pnpm --filter @sl/web exec vitest run tests/patients/cpf-lookup.test.tsx --maxWorkers=1`: aprovado, saída 0; 65 testes passaram.
- `pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"`: aprovado, saída 0.
- `git diff --check`: aprovado.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: não executou os cenários; servidor bloqueado pelo sandbox com `listen EPERM: operation not permitted 0.0.0.0:3200`, saída 1.
- A tentativa inicial `pnpm --filter @sl/web test -- tests/patients/cpf-lookup.test.tsx` foi interrompida (saída 130) após iniciar a suíte ampla; o teste direcionado foi chamado via `exec vitest` acima.

## Solicitações ao Claude

- Executar E2E fora da restrição de abertura de porta e atualizar as expectativas sob sua responsabilidade para os novos textos e campos.
- Revisar visualmente em 375 px, inclusive diálogo com e-mail longo, ausência de rolagem lateral e navegação/foco em navegador real. O jsdom não valida dimensões nem a quebra visual de linhas.
- Nenhuma lacuna identificada na fachada, no mock ou nos contratos 0.59.0. Nenhuma dependência nova necessária.

Alterações deixadas na worktree, sem commits e sem acesso à rede externa. Fachada, mocks, contratos, E2E e regras de salvamento permanecem sem alterações.
