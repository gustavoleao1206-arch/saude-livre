# T-0080 — Cadastro de pessoa no agendamento

Implementação na worktree, sem commits, dependências novas, acesso à rede externa ou alterações em fachadas, mocks compartilhados, contratos, componentes UI e E2E. Há uma pendência de escopo para o título da consulta de CPF, detalhada abaixo.

## Alterações por arquivo

- `apps/web/src/features/appointments/patient-picker.tsx`: botão outline com UserPlus decorativo condicionado a `patients.write`; cadastro embutido no lugar da busca; nome inicial aparado, com pelo menos três letras e sem números; retorno do termo e do foco ao cancelar; seleção automática após criar; anúncio em `role="status"`; carregamento do duplicado pela fachada, alerta para inativo e tentativa novamente em erro. Respostas de leitura são invalidadas ao cancelar/sair; callbacks de criação antigos não substituem uma nova tentativa. Busca e formulário permanecem apenas no estado local. Botões permitem quebra de linha e a seção usa largura mínima zero.
- `apps/web/src/features/patients/form.tsx`: prop opcional `embedded`, ignorada quando existe `patient`; mantém criação como Paciente e esconde o seletor de papel; usa os callbacks de criação, cancelamento e escolha de duplicado. Títulos de dados pessoais, endereço e responsáveis passam a h3 no uso embutido. Na página, permanecem h2, o seletor, os links e a navegação original. Conserva schema, consulta de CPF, CEP, responsáveis, duplicidade e tratamento de erros existentes.
- `apps/web/src/features/patients/shared.tsx`: `DuplicateDialog.onUsePerson` opcional substitui “Abrir” por “Agendar para esta pessoa” apenas quando fornecido. Nome acessível distingue os candidatos, inclusive homônimos por número da opção. Mantém a confirmação de pessoa diferente e a seleção de responsável; ajusta o texto explicativo para a escolha embutida. Preserva o mecanismo Radix e a restauração de foco existentes.
- `apps/web/tests/appointments/screens.test.tsx`: amplia a fachada fictícia local com criação, duplicidade, consulta de CPF e controle de leitura; a busca respeita o termo/situação e a criação devolve `C.Patient` validado pelo schema e insere a pessoa no store da agenda. Acrescenta 15 cenários cobrindo permissão, busca vazia, teclado/foco, nome inicial inválido, criação seguida de agendamento com novo id, cancelamento, duplicado provável/exato, inativo, erro/repetição, confirmação de pessoa diferente, encaixe e foco no diálogo sobreposto.
- `apps/web/tests/patients/screens.test.tsx`: acrescenta regressão da página de criação (papel, títulos h2, Cancelar como link e push para o id criado) e reforça que a duplicidade mantém “Abrir”.

## Decisões de interface e acessibilidade

- Mesmo formulário completo nos dois fluxos; não foi criado cadastro simplificado nem regra cadastral nova.
- “Cadastro novo” recebe foco ao abrir; Cancelar devolve o foco ao botão e mantém o termo original, inclusive espaços. O termo aparado só é usado para preencher inicialmente o nome.
- Ao criar ou escolher um duplicado ativo, a pessoa é selecionada e a próxima etapa aparece sem navegação. “Trocar pessoa” retorna à busca vazia. O fluxo de pessoa vinculada por query string não foi alterado.
- O formulário permanece dentro do diálogo rolável do encaixe. Teste de componente comprova que a duplicidade recebe e contém o foco, e Escape fecha apenas esse diálogo e devolve o foco ao botão de salvar do formulário.
- Estados de sucesso/carregamento usam status; inatividade e falha usam alerta. Quebra de linha e limites de largura foram tratados no seletor e na ação de duplicidade. JSDOM não comprova geometria a 375 px; essa revisão permanece pendente.

## Verificações executadas

- Leitura de `AGENTS.md`, `apps/web/AGENTS.md`, `.ai/scope/T-0080.json` e `.ai/scope/codex.json`.
- Leitura dos guias locais do Next.js 16 sobre `use client` e `useRouter` antes da implementação.
- `pnpm --filter @sl/web lint` — aprovado após renomear a função assíncrona de escolha existente para `loadExisting` (o prefixo anterior era interpretado como hook pelo ESLint).
- `pnpm --filter @sl/web typecheck` — aprovado. Ajustados os tipos do mock e dos seletores de teste após a primeira execução.
- `pnpm --filter @sl/web test` — aprovado: **190 arquivos, 3.325 testes**. Avisos não impeditivos sobre canvas no JSDOM e resolução de caminhos do Vite.
- `pnpm --filter @sl/web test tests/appointments/screens.test.tsx tests/patients/screens.test.tsx -t 'T-0080'` — aprovado: **16 testes novos**; repetido após a correção de nome da função apontada pelo lint.
- `pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/src/features/patients/**" "apps/web/tests/appointments/**" "apps/web/tests/patients/**"` — aprovado.
- `git diff --check` — aprovado.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` — **bloqueado pelo sandbox**, antes de executar os cenários: `listen EPERM: operation not permitted 0.0.0.0:3200`. Não há resultado aprovado de E2E nem inspeção visual em navegador nesta entrega.

## Solicitações ao Claude / pendências

1. **Título da consulta de CPF:** `apps/web/src/features/patients/cpf-lookup.tsx` contém o h2 “Comece pelo CPF”, mas não está na lista `allowed` de `.ai/scope/T-0080.json`. Foi solicitada autorização específica na conversa; sem resposta até este relatório, o arquivo não foi alterado. Falta permitir uma prop opcional de nível de título (padrão h2), passar h3 pelo formulário embutido e testar esse título nos dois usos. Não foi feita manipulação imperativa do DOM para contornar o escopo.
2. **E2E e revisão visual:** executar fora da restrição de bind, conferir Novo agendamento e + Encaixe a 375 px, ausência de rolagem lateral, percurso completo do teclado e empilhamento visual da duplicidade. O foco e a contenção do diálogo já têm cobertura de componente, mas a geometria/empilhamento visual exigem navegador.
3. Não foi encontrada necessidade de alterar a fachada ou adicionar dependências. Só o mock local do arquivo de testes foi ampliado, conforme a tarefa; mocks compartilhados e E2E continuam sob responsabilidade do Claude.
