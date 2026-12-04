# T-0062 — Lista completa de pacientes

## Entrega

- `apps/web/src/features/patients/search.tsx`: adicionadas as abas **Todos os pacientes** (padrão) e **Buscar** para quem possui `patients.list`. A busca existente permanece intacta; sem a permissão, a página continua somente com busca e recentes. O botão Novo cadastro mantém a regra existente. A lista também funciona com `patients.list` sem `patients.read`, conforme o ADR-0036.
- `apps/web/src/features/patients/full-list.tsx`: lista pela fachada `usePatients().list()`, total localizado e singular, filtros de unidade/situação/inicial/tamanho, paginação, foco e rolagem ao título. Preserva a ordem da API.
- Tabela a partir de 768 px e cartões abaixo desse tamanho, usando a mesma estrutura sem duplicar dados ou links. Letras quebram em linhas, controles têm rótulos e estado selecionado; cores seguem os tokens dos temas, foco visível e animação do esqueleto respeitam movimento reduzido.
- Carregamento com esqueleto e `aria-busy`, mantendo o total anterior; vazios com os textos solicitados e limpeza dos filtros; `PatientError` e Tentar novamente, incluindo espera do 429 e mensagem de validação associada à unidade.
- `apps/web/tests/patients/full-list.test.tsx`: 32 cenários novos com mocks existentes, sem rede. Cobrem permissões, abas e teclado, total, ordem, paginação/foco, cada filtro, normalização e restauração da URL, retorno de cadastro, vazios, erros, dados ausentes, respostas atrasadas e consultas duplicadas no StrictMode.
- `apps/web/tests/patients/screens.test.tsx`: o mock de navegação dos testes existentes abre explicitamente a aba Buscar.

## Decisões

- A URL é a fonte de estado, usando somente `aba`, `pagina`, `tamanho`, `unidade`, `inicial` e `situacao`, com `router.replace` e `scroll: false`. Valores das abas: `todos` e `buscar`; situações: `active`, `inactive` e `all`.
- Cada campo é validado pelo contrato; uma unidade também deve existir em `session.units`. Valores inválidos voltam individualmente ao padrão. A URL é reconstruída pela lista de chaves permitidas, removendo parâmetros desconhecidos.
- Qualquer filtro, inclusive tamanho da página, diferente do padrão acrescenta “com estes filtros”. Alterar filtro retorna à página 1; Limpar filtros restaura todos os padrões.
- A lista permanece montada, oculta, ao abrir Buscar. Apenas o último pedido é reutilizado em memória para evitar consumo extra do limite por renderização, StrictMode ou alternância de abas. Não existe armazenamento persistente. A limpeza do efeito descarta observadores antigos e impede respostas fora de ordem de substituir o resultado atual.
- A paginação existente recebe índice a partir de zero; a fachada recebe página a partir de um. A rolagem ao título é imediata, sem animação.
- Reutilizados `Pagination`, `EmptyState`, `StatusBadge`, `PatientError`, `selectClass`, `ageLabel`, `formatNumber` e `formatDate`. Selos Inativo/Pendências/Menor usam o primitivo Badge para manter os rótulos exatos sem ampliar o escopo dos componentes compartilhados.

## Verificação final

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 |
| `pnpm --filter @sl/web test` | Aprovado, saída 0: 164 arquivos, 2.967 testes |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 |
| `git diff --check` | Aprovado |

A suíte emite avisos sobre `vite-tsconfig-paths` e `HTMLCanvasElement.getContext` no ambiente jsdom, sem falhas. As falhas intermediárias nos testes novos (espaço no nome acessível do total) e no typecheck (opção de consulta dos testes) foram corrigidas antes da execução final acima.

## Fora desta entrega

- E2E não executado nem alterado: responsabilidade do Claude, conforme a instrução específica da T-0062.
- A inspeção visual em navegador nas larguras 375, 768 e 1440 px e nos temas claro/escuro não foi executada. O comportamento responsivo foi implementado; sua confirmação visual e a avaliação WCAG em navegador permanecem para a revisão/E2E.
- Fachada, contratos, mocks, backend, autenticação, dependências e arquivos de segurança não foram alterados. Não houve acesso à rede, commits ou dados reais.

## Solicitações ao Claude

Nenhuma dependência ou ampliação de escopo necessária. Revisar a entrega e executar o E2E/validação visual previstos para a tarefa.
