# T-0005 — Telas de pacientes (M02)

Responsável: Codex · Revisor: Claude Code · Data: 12/11/2026
Branch: `feature/codex-T-0005-pacientes`. Alterações deixadas na worktree, sem commits.

## 1. Resumo do que foi entregue

Implementadas busca/últimos abertos, cadastro, edição, detalhe, responsáveis/dependentes, inativação/unificação, reativação e revelação de identificadores. Incluída a seção Pessoas na busca global, com espera de 350 ms e navegação somente por UUID.

O mock implementa todas as operações de `PatientsData`, incluindo consentimentos e termos para a T-0006. Contém 40 pessoas sintéticas, CPFs/CNS gerados e validados, famílias, responsável financeiro, menor sem CPF, estrangeiro, curatela, nomes sociais, inativos e pendências. Valida contratos e regras, aplica limites por usuário, mantém recentes e reverte operações compostas que falham.

Caso criança com mãe cadastrada no mesmo envio validado em teste de componente e de dados, inclusive o dependente no cadastro da mãe. Testes também cobrem duplicidade antes/depois do envio, confirmação, erros aninhados, máscaras, conflito de versão, recarga preservando a massa, inativação, duplicado, reativação e proteção do último legal.

Lint, tipos, formatação e 507 testes passaram. **E2E e validação visual/axe em navegador não foram executados até o fim:** o sandbox recusou a abertura da porta 3205. Não há alegação de aprovação visual ou de zero violações axe.

## 2. Arquivos criados/alterados — lista completa

Alterados:

- `apps/web/src/app/(app)/pacientes/page.tsx`
- `apps/web/src/app/(app)/pacientes/novo/page.tsx`
- `apps/web/src/components/shell/global-search.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/mocks/mocks.test.ts`
- `apps/web/src/mocks/patients/data.ts`
- `apps/web/src/mocks/session.ts`

Criados:

- `apps/web/src/app/(app)/pacientes/[id]/page.tsx`
- `apps/web/src/app/(app)/pacientes/[id]/editar/page.tsx`
- `apps/web/src/components/shell/global-search.test.tsx`
- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/patients/fields.tsx`
- `apps/web/src/features/patients/form.tsx`
- `apps/web/src/features/patients/search.tsx`
- `apps/web/src/features/patients/shared.tsx`
- `apps/web/src/mocks/patients/store.ts`
- `apps/web/src/mocks/patients/README.md`
- `apps/web/tests/patients/data.test.ts`
- `apps/web/tests/patients/screens.test.tsx`
- `apps/web/e2e/patients.spec.ts`
- `.ai/handoffs/T-0005-codex.md`

## 3. Telas e componentes

| Tela/componente | Conteúdo |
|---|---|
| `/pacientes` | Busca única, documento estrangeiro em campos próprios, nascimento, inativos, recentes, limites e truncamento |
| `/pacientes/novo` | Papéis, máscaras, endereço, observações, responsável automático para menor e duplicidade |
| `/pacientes/[id]` | Dados pessoais, máscaras/revelação, contatos dos responsáveis do menor, pendências, vínculos/histórico, dependentes e situação |
| `/pacientes/[id]/editar` | Formulário reutilizado, campos alterados apenas, versão e recarga em conflito; identificadores novos em campos vazios |
| `PatientSearch` | Busca reutilizada na seleção de responsável e do cadastro correto |
| `PersonFields`, `GuardianFields`, `RelationshipFields` | Campos com React Hook Form/FormField, máscaras e regras visuais por idade/parentesco |
| `PatientDialog`, `DuplicateDialog` | Confirmações com Radix, foco de retorno, candidatos mínimos e confirmação explícita |
| Busca global | Seção Pessoas com `patients.read`, espera de digitação, nome exibido, idade e máscara curta |
| `PatientsData` fictícia | Pessoas, responsáveis, consentimentos, termos, limites, transações em memória e respostas dos contratos |

## 4. Decisões de UX e justificativas

- Listas em cartões compactos que quebram linha: nome, idade, máscara, unidade e selos sem exigir largura de tabela no celular.
- Não há listagem geral: a entrada mostra apenas os últimos cadastros abertos pelo usuário.
- Busca explícita nas páginas e espera de digitação na busca global; solicitações antigas não substituem resultados de buscas mais recentes.
- Documento estrangeiro fica em uma modalidade própria, evitando interpretar números de passaporte como telefone/CPF.
- O responsável aparece automaticamente quando a data indica menor. É possível cadastrar junto ou selecionar uma pessoa existente; a seleção preserva nome exibido e máscara.
- Parentescos incompatíveis desabilitam o legal e explicam a opção financeira. Responsável adolescente recebe aviso sem bloqueio.
- CPF/CNS existentes ficam como referência mascarada fora dos inputs. Edição envia somente campos alterados; mudar para documento estrangeiro exige o documento completo. Não se envia máscara como identificador.
- Provável duplicidade abre diálogo; identificador exato bloqueia e oferece abertura do cadastro. Erros da API usam os caminhos de `problemFieldErrors`, com link junto ao campo duplicado.
- Conflito oferece recarga do registro pela fachada, preservando o estado em memória do mock.
- Observações têm aviso permanente sobre informações de saúde e contador de 500 caracteres.
- Reutilizados PageHeader, FormField, StatusBadge, EmptyState, ErrorState e componentes UI sem alterações nesses arquivos.
- Todas as páginas usam `requireSession`, `SessionSync` e checagem de permissão. Formulários declaram `method="post"` como primeiro atributo.

## 5. Verificações executadas

Resultados da última execução de cada comando, após os ajustes correspondentes:

| Comando | Resultado | Nº de testes |
|---|---|---:|
| `pnpm --filter @sl/web lint` | Aprovado, sem erros ou avisos | — |
| `pnpm --filter @sl/web typecheck` | Aprovado (`next typegen` e `tsc --noEmit`) | — |
| `pnpm --filter @sl/web test` | Aprovado, 40 arquivos, 17,23 s | 507 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | Aprovado: `All matched files use Prettier code style!` | — |
| `WEB_PORT=3205 pnpm --filter @sl/web test:e2e` | Bloqueado antes de iniciar o navegador: `listen EPERM: operation not permitted 0.0.0.0:3205`; processo do webServer terminou com código 1 | 0 executados |
| `pnpm --filter @sl/web exec playwright test e2e/patients.spec.ts --list` | Aprovado: cenários reconhecidos, sem iniciar servidor | 9 descobertos, não executados |
| `node scripts/scope-guard.mjs` | Aprovado com política específica T-0005 | 21 arquivos |
| `git diff --check` | Aprovado | — |

Cobertura nova: 37 testes de dados, 18 de telas, 3 da busca global e 1 da matriz de permissões. A suíte completa também mantém os testes anteriores de formulários seguros e páginas protegidas.

Os nove E2E incluem seis combinações de largura/tema (375, 768, 1440 × claro/escuro), cada uma visitando as quatro páginas e executando axe; mais busca/edição/revelação/privacidade, criança com mãe e provável duplicidade. Sua descoberta não comprova execução nem aprovação.

## 6. Desvios do escopo e motivo

Nenhuma alteração fora dos caminhos permitidos. Nenhuma dependência adicionada, nenhum contrato/backend/fachada alterado, nenhuma operação de commit/push/merge e nenhum acesso externo à rede.

A execução E2E foi tentada conforme solicitado, mas impedida pelo sandbox. A exceção prevista no prompt foi registrada; não foi feita tentativa de contornar a restrição.

## 7. Pendências e limitações

- Executar E2E fora deste sandbox e verificar os resultados de axe, largura e temas no navegador. A responsividade e o contraste ainda não têm homologação visual nesta entrega.
- O mock é volátil por contexto JavaScript. Recarregar a página reinicializa a massa; navegação dentro da aplicação preserva as alterações. Não utiliza storage, banco nem persistência entre abas/processos.
- Os limites fictícios usam janelas móveis de uma hora/24 horas e são por usuário dentro do tenant. A implementação persistente e a auditoria cabem à API real.
- O reconhecimento de vínculo de rede no mock acompanha o perfil `admin` de `mocks/session.ts` (`roleLabel: Administradora`). Não representa autorização real.
- `isPatient` é o papel persistido pelo contrato; responsável legal/financeiro é caracterizado pelos vínculos. A escolha visual “responsável/só pagador” não cria um campo novo no contrato.
- Termos/controladores são demonstrativos. Quadros e telas de consentimentos/configurações permanecem na T-0006, conforme escopo.

## 8. Solicitações ao Claude

- Executar `WEB_PORT=3205 pnpm --filter @sl/web test:e2e` em ambiente com permissão de abertura de porta e revisar a validação visual/axe antes da homologação.
- Na C-07, substituir a implementação da fachada preservando a interface; os componentes não chamam `fetch`. Confirmar no ambiente integrado o corpo POST da busca, os limites persistentes e a auditoria/revelação.
- Nenhuma solicitação de dependência, alteração de design system ou alteração de contrato.

## 9. Riscos percebidos

- Segurança: checagens de permissão e limites do mock são somente UX/simulação. A API real continua responsável por autorização, isolamento, cifragem e auditoria.
- LGPD: componentes mantêm buscas e números revelados em estado local, sem parâmetros de URL, storage ou console; navegação usa UUID. A privacidade de requisições tem cenário E2E criado, mas ainda precisa da execução bloqueada pelo sandbox e da confirmação na C-07.
- Acessibilidade: componentes existentes, rótulos/erros associados, foco de diálogos e selos textuais foram reutilizados. Ausência de violações axe e adequação visual nas larguras exigidas **não foram confirmadas em navegador**.
