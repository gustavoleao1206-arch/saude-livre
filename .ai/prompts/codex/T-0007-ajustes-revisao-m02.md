# T-0007 — Ajustes de tela da revisão final do M02

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0007.json` — **escopo desta tarefa**. O Claude corrige a API ao mesmo tempo (`apps/api`).
3. `.ai/architecture/M02-pacientes-clientes.md` (2.3, 2.4, 3.7, 4) e `.ai/contracts/CHANGELOG.md` (0.3.0 a 0.3.2).
4. As entregas da T-0005 e da T-0006, já integradas: `src/features/patients/**`, `src/mocks/patients/**`, `src/components/shell/global-search.tsx`, testes e E2E de pacientes.
5. Tela de auditoria (T-0003): `src/features/admin/audit.tsx` e `audit-changes.ts`.
6. Fachadas (do Claude, só importar): `src/features/patients/data.ts` (já ligada à API real) e `src/features/admin/data.ts` (`listAuditEvents` aceita `entityType` e `entityId`).

## 1. Identificação

- Tarefa: **T-0007**
- Worktree: `../saude-livre-worktrees/codex-T-0007` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0007-ajustes-revisao-m02` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.**

## 2. Correções (achados da revisão independente final)

### F1 (alta) — "Quem abriu este cadastro" (2.4.11)

- **Tela de auditoria:** ganha o filtro **"Registro"**: o id (UUID) do registro, com `entityType` já existente. Valide como UUID antes de enviar.
- **Filtros pela URL:** a tela aceita `entityType` e `entityId` iniciais pela URL (`/auditoria?entityType=patient&entityId=<uuid>`). O id do paciente já aparece na URL do detalhe e não é dado pessoal; **não** aceite nenhum outro filtro pela URL.
- **Detail do paciente:** link **"Quem abriu este cadastro"**, só para quem tem `admin.audit.read`. Ele abre a auditoria filtrada pelo paciente.
- **Nome do paciente na auditoria (regra nova da API):** o nome exibido aparece **só** quando a lista está filtrada por um `entityId`. Nas listas gerais, a coluna "Alvo" mostra "Paciente". A tela usa o que a API devolver.

### F6 / S10 — Busca global sem gastar o limite

Hoje, para nomes, ela dispara uma busca de pessoas a cada pausa de 350 ms, inclusive quando a pessoa só digita "Configurações" para navegar. Cada busca conta no limite por hora e grava `patient.searched` na auditoria.

- A seção "Pessoas" **só busca com Enter** (para nome também) ou ao escolher um item explícito "Buscar pessoas por "…"".
- A navegação por páginas e ações continua filtrando enquanto se digita, sem chamar a API.
- **Teste:** digitar "Configurações" não chama `search`.

### Regra nova da busca (contratos 0.3.3, mesma função `classifyPatientQuery`)

- Palavras com 1 letra são ignoradas.
- O termo precisa ter ao menos uma palavra com 3 ou mais letras: `"a a a"` passa a ser inválido.

A tela já usa a função do contrato e só precisa mostrar o aviso `PATIENT_QUERY_HINT`. Ajuste os testes que dependiam da regra antiga.

### F7 (média) — Responsável novo de adulto

- **Padrão para dependente maior de idade:** parentesco **"Outro"**, só **financeiro**.
- **Curador:** só por escolha explícita, com o aviso "Curador é responsável legal: só para adulto sob curatela".
- **Para menor:** continua mãe, legal e financeiro.
- **Onde:** `detail.tsx` (vincular responsável) e `form.tsx` (`guardianDefault`).

### F8 (média) — Família: usar o cadastro que já existe

- **Duplicidade no responsável novo:** quando "Cadastrar responsável aqui" encontra a pessoa (mesmo CPF com `existingId`, ou provável duplicidade), o diálogo oferece **"Usar este cadastro como responsável"**. A escolha troca o responsável novo por `guardianId` com o id escolhido e mantém o resto do formulário da criança.
- **Papel do responsável novo:** o campo de papel ("também é paciente") passa a existir para o responsável novo (`isPatient`). É o exemplo "a mãe que se vacina e traz o filho". Marcado, valem as exigências de paciente (nascimento e sexo).

### F9 (média) — "Autorizar" com os canais vigentes

- **Quando pré-marcar:** quando quem autoriza é a **mesma** pessoa do último registro da finalidade e essa autorização ainda vale (não está bloqueada por `giver_no_longer_valid`).
- **O que pré-marcar:** os canais vigentes. Assim, acrescentar o SMS não revoga o WhatsApp.
- **Outra pessoa:** se o autor escolhido mudar, desmarque tudo e explique: "Outra pessoa autorizando: marque os canais que ela autoriza agora".
- **Teste:** os dois casos.

### F10 (média) — Auditoria do M02 legível

**Em `audit-changes.ts`:**
- **Rótulos pt-BR para os campos dos eventos do M02:** `kind`, `results`, `truncated`, `includeInactive`, `dateFilter`, `fields`, `identifiers`, `guardians`, `consents`, `acknowledgedDuplicates`, `candidates`, `reasons`, `reason`, `duplicateOfId`, `moved.*`, `previousReason`, `patientId`, `guardianId`, `relationship`, `isLegal`, `isFinancial`, `newGuardian`, `purpose`, `channels`, `givenBy`, `method`, `origin`, `termVersion`, `bucket`, `limit`, `windowHours`, `version`, `controllers`.
- **Valores com os catálogos do contrato:**
  - tipo de busca: nome, CPF, CNS, documento estrangeiro, telefone e "conferência de duplicidade" (`duplicate_check`, novo);
  - motivos de inativação;
  - parentescos;
  - finalidades, canais e formas;
  - `bucket` de limite: buscas, documentos sem resultado, cadastros abertos, mostrar documentos.
- **Campos `fields`:** nomes dos campos do cadastro em pt-BR.

**Na lista:** o evento `patient.usage_limit_reached` tem destaque visual, com selo e texto, não só cor (2.4.9).

### F12 (baixa) — Idade, maioridade e pendências

- **Idade:** listas, busca global e cabeçalho do detalhe mostram a idade. Bebês com menos de 1 ano aparecem em meses (ex.: "8 meses"); depois, "12 anos". Mantenha o selo "Menor".
- **Vínculo que perdeu efeito aos 18:** quando o dependente é maior de idade e o parentesco é mãe, pai, tutor ou guardião, o vínculo mostra **"Maior de idade: vínculo só financeiro"**, ou "Maior de idade" se não for financeiro, em vez de "Legal sem efeito hoje".
- **Edição:** a tela de edição mostra as pendências do cadastro (`pendingIssues`) no topo.

### S6 (parte de tela) — Reativar duplicado

Regra nova da API:
- só administração **de rede** reativa um cadastro **marcado como duplicado** (como já é com óbito);
- a reativação **revoga** os consentimentos que o duplicado ainda tinha.

Na tela:
- o botão "Reativar" de um duplicado só aparece para vínculo de rede;
- o diálogo avisa: "Os consentimentos deste cadastro serão revogados; os vigentes estão no cadastro correto";
- a recusa `access.forbidden` mostra "Só a administração da rede reativa um cadastro duplicado".

### S8 (parte de tela) — Data de nascimento obrigatória para autorizar

Regras novas da API:
- autorização dada pelo **próprio titular** exige data de nascimento no cadastro (`validation_failed` em `givenBy`, com a mensagem da API);
- não é possível apagar a data de nascimento de quem tem responsável legal ativo (`validation_failed` em `birthDate`).

Na tela:
- em "Autorizar", sem data de nascimento, explique "Informe a data de nascimento no cadastro antes de registrar a autorização do próprio titular" e ofereça o link "Editar cadastro";
- mostre os dois erros nos campos.

### Outras mudanças da API que a tela precisa tratar

- **`PATCH` sem nenhuma alteração** → `validation_failed` (caminho vazio, "Nenhuma alteração para salvar"). A tela já evita esse envio; garanta a mensagem.
- **Reativar quem já está ativo** → `validation_failed` ("O cadastro já está ativo"). O botão não deve aparecer para ativo.
- **Termo de consentimento que não nomeia o CNPJ da unidade ativa** → `consent.term_invalid` em `termId`, na autorização: "Esta versão do termo não nomeia o CNPJ desta unidade. Publique uma nova versão em Configurações". Mostre no campo. Na tela de "Autorizar", ofereça primeiro as versões publicadas que nomeiam o CNPJ (os `controllers` do termo) e sinalize as que não nomeiam.

## 3. Mock

- **Mesmas regras da API:** atualize `src/mocks/patients/**` com as mesmas regras desta tarefa:
  - busca com a regra 0.3.3;
  - reativação de duplicado só pela rede, com revogação;
  - data de nascimento obrigatória para a autorização do próprio titular;
  - `PATCH` vazio recusado;
  - termo que não nomeia o CNPJ da unidade.
- **README e testes:** atualize o README e os testes.
- **Auditoria:** se o mock de administração precisar de eventos do M02 para os testes, inclua alguns fictícios.

## 4. Testes

Rode os comandos de sempre e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3207 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre
```

**Vitest:** um teste para cada item da seção 2.

**Playwright:** ajuste `e2e/patients.spec.ts` e `e2e/patients-consents.spec.ts` ao que mudou, mantendo o axe nas telas.

## 5. Arquivos

**Permitidos:** exatamente os de `.ai/scope/T-0007.json`.

**Proibidos:** todo o resto. Em especial:
- as fachadas (`data.ts`);
- `components/ui` e `components/ds`;
- `e2e/support/**` e `e2e/*-real.spec.ts`;
- `packages/**` e `apps/api/**`.

Sem dependências novas, sem rede e sem commits.

## 6. Relatório — `.ai/handoffs/T-0007-codex.md`

1. Resumo
2. Arquivos criados/alterados
3. O que foi feito em cada item da seção 2
4. Resultado de cada comando da seção 4
5. Desvios, pendências e solicitações ao Claude
6. Riscos percebidos
