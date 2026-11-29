# T-0025 — Relatório de entrega do Codex

## 1. Resumo do que foi entregue

O novo cadastro começa pela seção “Comece pelo CPF”, com CPF e nascimento antes dos demais campos. A consulta usa exclusivamente `cpfLookup` da fachada existente, por clique, após validação pelo contrato. Preenche nome civil e nome social retornados, pede confirmação para substituir nomes diferentes e mostra situação cadastral e nota de simulação. Divergências e erros permitem continuar à mão; os erros exibem o `detail` no topo da seção.

A edição mantém a ordem anterior e não oferece consulta. “Ainda sem CPF” continua disponível para menores e esconde a consulta. A opção de estrangeiro sem CPF também esconde a consulta e mantém os campos do documento estrangeiro. A checagem de duplicidade permanece no fluxo existente de envio.

## 2. Arquivos criados/alterados

- `apps/web/src/features/patients/cpf-lookup.tsx` — novo componente de consulta e confirmação.
- `apps/web/src/features/patients/form.tsx` — seção inicial apenas na criação.
- `apps/web/src/features/patients/fields.tsx` — campos reaproveitados sem repetir CPF/nascimento na criação; estado de documento estrangeiro compartilhado pelo formulário.
- `apps/web/src/mocks/patients/data.ts` — consulta simulada com validação, permissão e limites próprios.
- `apps/web/src/mocks/patients/store.ts` — contadores de consulta contendo somente horários.
- `apps/web/src/mocks/patients/README.md` — documentação da simulação.
- `apps/web/tests/patients/cpf-lookup.test.tsx` — 15 testes de componente.
- `apps/web/tests/patients/cpf-lookup-data.test.ts` — 4 testes do mock.
- `.ai/handoffs/T-0025-codex.md` — este relatório.

## 3. Componentes

| Componente | Caminho | Variantes/estados | Testes |
| --- | --- | --- | --- |
| CpfLookupSection | `apps/web/src/features/patients/cpf-lookup.tsx` | Inativo, pronto, carregando, regular, suspenso, divergência, erro, confirmação, sem CPF | Validação, clique explícito, preenchimento, preservação do nome social, confirmação por teclado, erros 503/429, resposta atrasada e limpeza do resultado |
| PatientForm | `apps/web/src/features/patients/form.tsx` | Criação/edição | Ordem inicial e anterior; salvamento manual após falha com checagem de duplicidade |
| PersonFields | `apps/web/src/features/patients/fields.tsx` | `cpfFirst`, edição, responsável, estrangeiro | Sem repetição de campos; menor ainda sem CPF; documento estrangeiro; regressões da suíte existente |
| PatientDialog (reutilizado) | `apps/web/src/features/patients/shared.tsx` (sem alteração) | Substituir/Manter o meu | Foco inicial conservador, Tab/Enter, Escape e retorno do foco |

## 4. Decisões de design e justificativas

- Grade `sm:grid-cols-2` para CPF e nascimento lado a lado em 768 px; empilhamento em telas menores. Campos usam `min-w-0`; botão permite quebra de texto e tem altura mínima de 44 px.
- Uso dos componentes e tokens existentes. Avisos usam `text-warning` sobre `bg-warning-soft`; nenhum texto dourado sobre branco foi introduzido.
- Seção nomeada, campos com rótulos, resultado em `role="status"`, erros em `role="alert"`, botão com `aria-busy` e animação desativada com movimento reduzido.
- A confirmação protege tanto o nome civil quanto o social. “Manter o meu” recebe foco primeiro; Escape também preserva os valores. Nome social ausente na resposta não apaga o informado.
- Alterações em CPF/nascimento limpam resultado, erro e confirmação. Respostas de consultas anteriores são descartadas mesmo quando o usuário muda e depois restaura os valores; desmontar o componente também invalida a resposta. Nomes já aplicados continuam como campos editáveis do cadastro.
- O mock usa as mesmas listas de nomes e a soma dos dígitos da API simulada. Seus limites são separados dos de busca: 20/h e 100/dia por pessoa, mantendo somente horários em memória.

## 5. Validações executadas

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem erros ou avisos na execução final | — |
| `pnpm --filter @sl/web typecheck` | Aprovado: `Types generated successfully`, `tsc --noEmit` com saída 0 | — |
| `pnpm --filter @sl/web test` | Aprovado: `Test Files 95 passed (95)`; `Tests 1864 passed (1864)` | 1.864 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado: `All matched files use Prettier code style!` | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1 | Nenhum executado |
| `git diff --check` | Aprovado, sem problemas de whitespace | — |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0025` | Aprovado: 9 arquivos, todos no escopo de T-0025 | — |

A suíte Vitest emite um aviso informativo já existente de `vite-tsconfig-paths`, recomendando a resolução nativa do Vite. Nenhuma configuração ou dependência foi alterada.

## 6. Capturas de tela

Não produzidas: o sandbox impediu iniciar o servidor local na porta 3200. O layout em 768 px está implementado, mas a conferência visual em navegador não foi realizada nesta sessão.

## 7. Desvios do escopo

Nenhum. Alterações limitadas aos caminhos permitidos em `.ai/scope/T-0025.json`. Sem commits, dependências novas ou acesso a serviços externos. Fachadas, contratos e arquivos de E2E/API fictícia não foram editados.

## 8. Limitações e pendências conhecidas

- Executar os E2E existentes e conferir o layout em 768 px em um ambiente que permita iniciar o servidor local.
- A integração real com Serpro continua dependente do contrato, conforme ADR-0012. A interface já distingue `source: "simulated"` pela nota solicitada.

## 9. Solicitações ao Claude

Nenhuma solicitação de dependências, contrato, endpoint ou configuração. Para fechar a validação de navegador, executar `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` fora desta restrição de sandbox e conferir a tela em 768 px. Não foram criados E2E nesta tarefa.

## 10. Riscos percebidos

- LGPD: CPF, nascimento e resposta permanecem no estado do formulário/componente e são passados à fachada existente. Não foram introduzidos URL com dados pessoais, console, storage ou persistência da resposta. O mock mantém apenas horários de uso, além de sua massa sintética existente.
- Segurança: a autorização real permanece na API; o mock reproduz a exigência de `patients.write`. Nenhuma regra de autenticação/autorização foi alterada.
- Acessibilidade: teclado e foco da confirmação verificados nos testes de componente. Validação visual e de acessibilidade no navegador permanece pendente pelo bloqueio do servidor local.
- Desempenho: consulta somente por clique; cliques repetidos ficam bloqueados durante a chamada. Respostas desatualizadas não alteram o formulário.
