# T-0005 — Telas de pacientes (M02)

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md` — regras e limites. Em caso de conflito, o AGENTS.md prevalece.
2. `.ai/scope/T-0005.json` — **escopo desta tarefa**. O Claude trabalha ao mesmo tempo na API (`apps/api`). O scope guard reprova qualquer arquivo fora dos caminhos permitidos.
3. `.ai/architecture/M02-pacientes-clientes.md` — regras de negócio aprovadas pelo proprietário. Leia com atenção:
   - 2.3 (permissões e papéis);
   - 2.4 (regras: campos e papéis, duplicidade, menores e responsáveis, inativação, mascaramento, busca e limites);
   - 3.7 (integração com o frontend);
   - 4 (rotas, esquemas e códigos de erro).
4. `.ai/contracts/CHANGELOG.md`, entradas 0.3.0 e 0.3.1 — mapa rota → permissão → esquema.
5. Contratos em `packages/contracts/src/` (SOMENTE LEITURA): `patients.ts`, `consents.ts`, `br.ts` (CPF, CNS, telefone, CEP), `problems.ts`, `problem.ts` (`existingId`, `duplicates`, `retryAfterSeconds`), `permissions.ts`, `session.ts`, `common.ts`.
6. **`apps/web/src/features/patients/data.ts` (do Claude, só importar):** a interface `PatientsData` e `createPatientsData(session)`. As telas usam SÓ esta fachada. Até a integração (C-07), ela devolve o mock que você vai escrever (`createPatientsMock`, seção 3); depois, o Claude a liga à API real sem mudar a interface.
7. `apps/web/src/lib/api/problem.ts` (do Claude, só importar): `ProblemError`, `problemFromCode`, `problemMessage`, `problemFieldErrors`.
8. Entregas anteriores, para reutilizar **sem editar**: `src/components/ui`, `src/components/ds` (DataTable, FormField, StatusBadge, EmptyState, ErrorState, PageHeader…) e `src/components/shell`. As telas de administração (`src/features/admin`, T-0003) são a referência de padrão de formulário, Sheet/Dialog, mensagens de erro e testes.
9. Documentação do Next.js 16 em `apps/web/node_modules/next/dist/docs/` (rotas dinâmicas `[id]`).

## 1. Identificação

- Tarefa: **T-0005**
- Worktree: `../saude-livre-worktrees/codex-T-0005` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0005-pacientes` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.** Deixe as alterações na worktree.

## 2. Objetivo

Construir as telas do **cadastro único de pessoas da rede** (pacientes, responsáveis e pagadores):
- busca e "últimos abertos";
- cadastro e edição;
- detalhe, com responsáveis, dependentes, inativação, marcação de duplicado e "mostrar identificadores";
- pessoas na busca global (Ctrl/⌘+K).

Consentimentos (quadro, registro e histórico) e Configurações (termos, limites, MFA para todos) são da **T-0006**, não desta tarefa. Mas o mock (seção 3) já implementa todas as operações da fachada, inclusive as de consentimento e termos.

## 3. API fictícia (mock) — obrigatória

Crie em `src/mocks/patients/`:
- `data.ts` — substitua o ponto de partida atual. Mantenha a assinatura `export function createPatientsMock(session: C.SessionContext): PatientsData`.
- `store.ts` — massa e estado em memória.
- `README.md` — as regras implementadas, uma por linha, com o código de erro.

**Regras gerais da camada:**
- latência de 200 a 400 ms;
- erros lançados como `ProblemError(problemFromCode(código, { errors, existingId, duplicates, retryAfterSeconds }))`;
- **corpo validado pelo esquema do contrato** antes de qualquer regra; o dado inválido vira `validation_failed` com `errors[].path` igual a `issue.path.join('.')` (pessoas aninhadas incluídas, ex.: `guardians.0.newGuardian.cpf`);
- respostas no formato exato do contrato (`PatientSchema.parse` nos testes);
- **"hoje" e a idade no fuso da unidade ativa** (`session.units[].timezone`), com `ageOn`/`isMinorOn` do contrato;
- permissões pela sessão: sem a permissão da rota → `access.forbidden`;
- o perfil `admin` vale como vínculo **de rede**; os demais, como de unidade.

**Massa fictícia** (nunca dados reais):
- cerca de 40 pessoas, com CPFs **gerados** com dígito verificador válido (use `isValidCpf` para conferir) e CNS válidos (`isValidCns`);
- famílias (mãe com filhos menores, pai e avó só financeira);
- um menor "ainda sem CPF";
- um estrangeiro com passaporte;
- um adulto com curador;
- um cadastro inativo marcado como duplicado e um falecido;
- cadastros antigos com pendências;
- nomes sociais;
- termos publicados das duas finalidades e alguns consentimentos.

### 3.1 Regras que o mock deve aplicar (as mesmas da API real)

**Busca (`search`):**
- termo por `classifyPatientQuery`: nome (cada palavra do termo precisa aparecer no nome civil ou social normalizado, por `normalizePersonName`), CPF (11 dígitos válidos: junta CPF e telefone), CNS, telefone (compara os dígitos) e documento estrangeiro (campo próprio `foreignDocument`);
- filtro `birthDate`; inativos só com `includeInactive`;
- ordem: no nome, primeiro quem começa pelo termo, depois por nome exibido;
- no máximo 50 itens, com `truncated: true` se havia mais;
- **limites por usuário**:
  - 300 buscas por hora;
  - 30 buscas por identificador **sem resultado** por dia;
  - estourou → `patient.usage_limit_reached` com `retryAfterSeconds`;
  - exponha em `store.ts` uma forma de baixar os limites nos testes.

**Últimos abertos (`recent`):** os 20 últimos cadastros diferentes abertos por `get`, do mais recente para o mais antigo.

**Abrir (`get`):** id inexistente → `resource.not_found`; entra nos últimos abertos; limite de 300 cadastros diferentes por dia (reabrir o mesmo não conta).

**Duplicidade (`duplicateCheck`, e repetida no `create`, no `update` com responsáveis novos e no `linkGuardian` com `newGuardian`):**
- `exact`: mesmo CPF, CNS ou documento estrangeiro (tipo + país + número), contando os inativos;
- `possible`, pessoas sem o mesmo identificador:
  - mesmo nome civil normalizado e mesma data de nascimento; ou
  - mesma data de nascimento, mesmo nome da mãe normalizado e ao menos uma palavra (3+ letras) em comum no nome;
  - exclui os inativados como duplicado e o `excludeId`;
- candidato só com `id`, `displayName`, `birthDate`, `cpfHint`, `registeredUnitName`, `status` e `reason`.

**Cadastrar (`create`) — erros na ordem:**
1. esquema do contrato (`validation_failed`);
2. **campos por papel** (`validation_failed` com o caminho do campo):
   - paciente (`isPatient`) sem `birthDate` ou sem `sex`;
   - responsável legal novo sem `birthDate`;
   - `cpfPending` em quem não é menor (`cpfPending`: "\"Ainda sem CPF\" vale só para menor de idade");
   - maior de idade (ou sem data de nascimento) sem telefone (`phones`);
   - data de nascimento futura no fuso da unidade;
3. identificador já cadastrado:
   - `patient.cpf_duplicate`, `patient.cns_duplicate` e `patient.foreign_document_duplicate`, com `existingId`;
   - `errors[].path` no campo da pessoa certa, ex.: `cpf` ou `guardians.1.newGuardian.cpf`;
4. responsáveis:
   - menor sem nenhum responsável legal válido para menor → `patient.guardian_required` (caminho `guardians`);
   - vínculo legal com parentesco que não vale para a idade do dependente (`isLegalRelationshipValidFor`), responsável inexistente, inativo, a própria pessoa ou já vinculado → `patient.guardian_invalid` (caminho `guardians.N.relationship` ou `guardians.N.guardianId`);
5. provável duplicidade de qualquer pessoa nova do corpo, com candidato fora de `acknowledgedDuplicateIds` → `patient.possible_duplicate` com `duplicates`;
6. consentimentos iniciais com as regras de `recordConsent`.
- Sucesso: `version: 1`, `registeredUnitName` = unidade ativa, e os vínculos e consentimentos gravados juntos.

**Editar (`update`):**
- inexistente → `resource.not_found`;
- `version` diferente da atual → `resource.version_conflict`;
- inativo → `patient.inactive`;
- as regras de campo valem **só para os campos enviados**, conferidas no resultado mesclado:
  - remover o CPF sem documento estrangeiro nem "ainda sem CPF" → `validation_failed` em `cpf`;
  - informar o CPF desmarca o "ainda sem CPF";
- nova data de nascimento que torna a pessoa menor sem responsável legal → `patient.guardian_required`, salvo se o mesmo corpo trouxer `guardians` (contrato 0.3.1);
- sucesso: `version + 1`.

**Pendências (`pendingIssues`, calculadas a cada leitura):**
- `cpf_missing`: sem CPF, sem documento e sem "ainda sem CPF";
- `cpf_pending_minor`: "ainda sem CPF";
- `phone_missing`: maior de idade sem telefone;
- `birth_date_missing` e `sex_missing`: só paciente;
- `legal_guardian_missing`: menor ativo sem responsável legal efetivo.
- O rótulo vem de `PATIENT_PENDING_ISSUE_LABELS`.

**Responsáveis:**
- `legalEffective` = vínculo legal + parentesco válido para a idade de hoje + responsável ativo (aos 18 anos, mãe/pai/tutor/guardião deixam de valer como legais);
- `linkGuardian`:
  - pessoa inativa → `patient.inactive`;
  - responsável dependente dela (ciclo), já vinculado ou mais de 4 ativos → `patient.guardian_invalid`;
- `updateGuardian` (desmarcar o legal ou trocar o parentesco) e `endGuardian`: se deixaria um menor ativo sem responsável legal efetivo → `patient.last_legal_guardian`;
- `linkId` de outra pessoa → `resource.not_found`.

**Mostrar identificadores (`revealIdentifiers`):**
- exige `patients.identifiers.reveal`;
- limites de 30 por hora e 100 por dia → `patient.usage_limit_reached`.

**Inativar (`inactivate`):**
- `version` e inativo como acima;
- `duplicate`:
  - o cadastro correto precisa ser outra pessoa, ativa e sem vínculo de responsável com esta → `patient.invalid_duplicate_target`;
  - leva ao cadastro correto os identificadores que ele não tem e os vínculos ativos (de responsável e de dependente);
  - para cada finalidade em que os **dois** têm registro de consentimento, grava no correto os canais comuns (`origin: duplicate_merge`), só se mudar algo;
- outros motivos: se a pessoa é o último responsável legal efetivo de um menor ativo → `patient.last_legal_guardian`;
- **exceção: óbito**, que é aceito; o dependente ganha a pendência `legal_guardian_missing`.

**Reativar (`reactivate`):**
- `version` como acima;
- óbito só com vínculo de rede (perfil `admin`); nos demais → `access.forbidden`.

**Consentimentos e termos:**
- `recordConsent`:
  - menor: só `givenBy: 'guardian'` com responsável legal efetivo daquela pessoa → `consent.guardian_required`;
  - termo em rascunho ou de outra finalidade → `consent.term_invalid`;
  - pessoa inativa só aceita revogação (canais contidos nos atuais) → `patient.inactive`;
- `consents`: estado por finalidade × canal com `canContact` e `blockedBy` (ver `CONTACT_BLOCK_REASONS`);
- termos: rascunhos só para `admin.settings.manage`; publicar só rascunho.

## 4. Telas (dentro do App Shell)

| Rota | Conteúdo |
|---|---|
| `/pacientes` | Campo de busca único (nome, CPF, CNS ou telefone), filtro opcional de data de nascimento, "incluir inativos" e um campo próprio para documento estrangeiro (tipo, país, número). **Sem "listar todos":** antes de buscar, mostra os "Últimos cadastros abertos" (`recent`). Resultado em lista ou tabela: nome exibido, idade (ou "Menor"), máscara curta do CPF, unidade de cadastro, selos de situação e de pendência. `truncated` → "Mostrando os 50 mais parecidos; refine a busca". Termo inválido → a mensagem `PATIENT_QUERY_HINT` no campo. Limite atingido → aviso com o horário de liberação. Botão "Novo cadastro" só com `patients.write`. |
| `/pacientes/novo` | Formulário de cadastro (detalhes abaixo). Ao salvar, vai para o detalhe. |
| `/pacientes/[id]` | Detalhe com seções: dados pessoais (nome civil, nome social, nascimento e idade, sexo, mãe), identificadores **mascarados** com "Mostrar completo" (só com `patients.identifiers.reveal`), contatos, endereço, observações, pendências em destaque, responsáveis (ativos e histórico) e dependentes, e situação. Ações com `patients.write`: Editar, Vincular responsável, Alterar/Encerrar vínculo, Inativar (motivos, inclusive "Marcar como duplicado" com busca do cadastro correto) e Reativar. Menor: os telefones mostrados são os dos responsáveis (`PatientRef.phones`). |
| `/pacientes/[id]/editar` | Mesmo formulário, preenchido, com `version`. Identificadores aparecem mascarados e só mudam digitando o número novo completo (o mascarado nunca volta para o campo). |
| Busca global (Ctrl/⌘+K) | Com `patients.read`, uma seção "Pessoas" usando `search` (mesma regra do termo, ao menos 3 letras ou identificador completo, com espera de digitação), mostrando só nome exibido, idade e máscara curta; Enter abre o detalhe. |

**Formulário de cadastro e edição:**
- **Papel da pessoa:** paciente, responsável ou só pagador. Os campos exigidos de cada papel seguem 2.4.2 e são indicados na tela.
- **Máscaras:** CPF, CNS, telefone com DDD (ou `+` internacional, até 2 números com "tem WhatsApp") e CEP.
- **Campos de escolha:** UF de `UF_CODES`; sexo de `PATIENT_SEX_LABELS`; parentesco de `GUARDIAN_RELATIONSHIP_LABELS`; tipo de documento de `FOREIGN_DOCUMENT_TYPE_LABELS`.
- **Opções:**
  - "Estrangeiro sem CPF" troca o CPF pelo documento estrangeiro;
  - "Ainda sem CPF" aparece **só** quando a data de nascimento indica menor;
  - "Mãe não declarada".
- **Responsável:** quando a data de nascimento indica menor, a seção "Responsável legal" aparece **sozinha** e é obrigatória. É possível escolher uma pessoa já cadastrada (busca) ou cadastrar o responsável ali (nome, nascimento, CPF, telefone…), marcando legal e/ou financeiro.
  - Os parentescos que nunca podem ser legais desabilitam o "legal", com explicação.
  - Responsável menor de 18 anos mostra um **aviso** (não bloqueia).
- **Observações:** aviso fixo "Não registre informações de saúde aqui", com contador de 500 caracteres.
- **Provável duplicidade:** antes de salvar, chame `duplicateCheck` (também para o responsável novo).
  - `exact`: bloqueia e oferece "Abrir o cadastro existente".
  - `possible`: um Dialog lista os candidatos com nome exibido, nascimento, máscara e unidade, com "Abrir" e "É outra pessoa, cadastrar mesmo assim". Essa opção envia os ids em `acknowledgedDuplicateIds`.
  - Se o `create` ainda responder `patient.possible_duplicate`, o Dialog volta com `duplicates`.
- **Erros da API:** chegam aos campos por `problemFieldErrors`, inclusive os aninhados.
  - Identificador repetido: mensagem no campo com o link para o `existingId`.
  - `resource.version_conflict`: aviso "Este cadastro foi alterado por outra pessoa" e "Recarregar".

**Navegação:**
- o item Pacientes já existe;
- a ação rápida "Novo paciente" passa a exigir `patients.write`;
- em `src/mocks/session.ts`, os perfis seguem 2.3: `recepcao` e `gerente` com `patients.read`, `patients.write` e `patients.identifiers.reveal`; `auditor` só com `patients.read`; `aplicador` sem acesso. Atualize o `mocks.test.ts`.

**Sem permissão:** cada página checa `session.permissions` e mostra "Você não tem acesso a esta área". É UX, não segurança.

## 5. UX, acessibilidade e LGPD

- Identidade e componentes da T-0001/T-0004, temas claro e escuro, utilizável em **tablet na recepção** (768 px) e no celular (375 px), sem rolagem horizontal da página.
- **WCAG 2.2 AA:**
  - campos com rótulo e erro anunciado;
  - foco gerenciado em Sheet e Dialog;
  - selos com texto (não só cor);
  - contraste de pelo menos 4,5:1.
- **Nome exibido = nome social, quando houver.** O nome civil aparece só no detalhe e no formulário.
- **Identificador completo** (depois de "Mostrar completo"):
  - fica só no estado do componente e some ao sair da página ou recarregar;
  - nada em URL, `localStorage`, `sessionStorage`, console ou log;
  - "Ocultar" volta à máscara.
- **Busca nunca na URL:** termo, CPF, telefone e documento ficam no estado do componente. Não use `searchParams` nem `router.push` com o termo. O detalhe é aberto por `/pacientes/[id]`.
- **Formulários:** React Hook Form, `zodResolver` com os esquemas do contrato (`PatientCreateRequestSchema`, `PatientUpdateRequestSchema`, `GuardianLinkRequestSchema`…).
- **Datas** exibidas em pt-BR; a idade calculada no fuso da unidade ativa.

## 6. Arquivos PERMITIDOS e PROIBIDOS

**Permitidos:** exatamente os de `.ai/scope/T-0005.json`:
- `src/app/(app)/pacientes/**`;
- `src/features/patients/**`, **exceto `data.ts`**;
- `src/mocks/patients/**`, `src/mocks/session.ts` e `src/mocks/mocks.test.ts`;
- `src/components/shell/global-search.tsx` e o teste dele;
- `src/config/navigation.ts`;
- `e2e/patients*.spec.ts`, `tests/patients/**` e o seu relatório.

**Proibidos:** todo o resto. Em especial:
- `src/features/patients/data.ts` (do Claude);
- `src/components/ui/**` e `src/components/ds/**` (peça mudanças pelo relatório);
- `src/features/admin/**`, `src/mocks/admin/**`, `e2e/support/**`;
- `packages/**` e `apps/api/**`.

Sem dependências novas, sem rede e sem commits.

## 7. Critérios de aceite

1. As telas da seção 4 funcionam com o mock, nos temas claro e escuro, em 375, 768 e 1440 px, sem rolagem horizontal da página.
2. As regras da seção 3.1 produzem os erros certos nas telas.
3. O caso principal funciona de ponta a ponta no mock: **criança com a mãe cadastrada junto**. A seção do responsável aparece sozinha e a mãe é cadastrada no mesmo envio. Depois, o detalhe mostra o vínculo e a mãe mostra o filho em dependentes.
4. A provável duplicidade aparece antes de salvar, e "cadastrar mesmo assim" funciona.
5. "Mostrar completo" só com a permissão, e o número completo não fica em URL nem em storage.
6. Nenhuma URL leva termo de busca ou identificador.
7. Nenhum componente chama `fetch`; tudo passa por `createPatientsData`.
8. Lint, tipos e testes verdes, e zero violações axe "serious" ou "critical" nas telas.
9. O scope guard aprova.

## 8. Testes obrigatórios

Execute e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
WEB_PORT=3205 pnpm --filter @sl/web test:e2e   # porta 3205; se o sandbox bloquear, registre
```

**Vitest** (`tests/patients/`, com `vi.mock("@/features/patients/data", …)` apontando para o mock, como em `tests/admin`):
- cada regra da seção 3.1 no mock, inclusive o formato das respostas pelo esquema do contrato;
- formulário:
  - seção de responsável aparece com data de menor;
  - "ainda sem CPF" só para menor;
  - parentesco que não pode ser legal;
  - erros aninhados no campo certo;
  - identificador repetido com o link;
  - conflito de versão;
- busca: termo inválido, `truncated`, limite atingido e "últimos abertos";
- detalhe:
  - "Mostrar completo" com e sem a permissão;
  - inativar, marcar duplicado e reativar;
  - encerrar o último responsável legal recusado.

**Playwright** (`e2e/patients.spec.ts`):
- buscar e abrir um cadastro;
- cadastrar criança com a mãe;
- provável duplicidade com "cadastrar mesmo assim";
- editar;
- mostrar identificadores;
- inspecionar as requisições e a URL da página para garantir que o termo de busca e o CPF nunca aparecem na URL;
- axe nas telas, em 375 e 1440 px.

## 9. Relatório — `.ai/handoffs/T-0005-codex.md`

1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Telas e componentes (tabela)
4. Decisões de UX e justificativas
5. Resultado de cada comando da seção 8 (comando | resultado | nº de testes)
6. Desvios do escopo e o motivo
7. Pendências e limitações
8. Solicitações ao Claude (design system, contratos, fachada, dependências)
9. Riscos percebidos (segurança, LGPD, acessibilidade)
