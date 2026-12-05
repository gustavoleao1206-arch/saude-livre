# T-0068 — As mães já cadastradas como responsáveis legais: o cartão do administrador e a sugestão no balcão

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0068.json`.
- A decisão é a `.ai/decisions/ADR-0040-mae-como-responsavel-legal.md`. Leia antes.
- O contrato é o 0.43.0 (`.ai/contracts/CHANGELOG.md`).

## O pedido

Pedido do proprietário (05/12/2026): "nos cadastros a responsável legal do menor é a mae cadastrada no sistema". Ele
escolheu **"Ligar a mãe já cadastrada (Recomendado)"**:
- uma ação do administrador procura, para cada menor sem responsável, o adulto cadastrado com o mesmo nome da mãe do
  cadastro;
- mostra a prévia: quantos ligam, quantos não têm a mãe cadastrada, quantos são homônimos;
- liga só depois do "Confirmar", como mãe, responsável legal e financeira;
- para os demais, no balcão a tela sugere a mãe ou abre o cadastro dela com o nome já preenchido.

Por quê: a carga inicial gravou o nome da mãe, mas não ligou ninguém. Os menores importados estão sem responsável
legal, e a aplicação de vacina no menor exige o responsável presente.

## O que já existe

- **A fachada de pacientes** (`createPatientsData(session)`, em `@/features/patients/data`; nas telas de pacientes,
  `usePatients()` de `features/patients/shared.tsx`):
  - `motherLinksPreview()` → `C.MotherLinkPreview`: **só contagens**, nenhum nome:
    - `minorsWithoutLegalGuardian`: menores ativos sem responsável legal;
    - `withoutMotherName`: desses, os sem o nome da mãe;
    - `linkable`, `motherNotFound`, `ambiguous`, `motherMissingBirthDate`, `notEligible`: um número por resultado;
    - `checkedAt`.
  - `applyMotherLinks({ expectedLinkable }, key?)` → `C.MotherLinkResult` (`linked`, `skipped` e `preview`, a prévia
    de depois). `expectedLinkable` é o `linkable` da prévia **mostrada**. Para repetir o MESMO pedido (a rede caiu
    antes da resposta), passe a mesma `key`; um clique novo, chave nova (`idempotencyKey()` de `@/lib/api/idempotency`).
  - Erros (`ProblemError`; use `problemMessage` como as outras telas):
    - `patient.mother_links_changed` (409): o número mudou desde a prévia; **nada foi ligado**;
    - `access.forbidden`: sem `admin.data.import` de rede ou sem `patients.write` na unidade ativa.
- **`Patient.motherSuggestion`** (`C.MotherSuggestion | null`): nulo quando a regra não se aplica (adulto, inativo, já
  com responsável legal ou sem o nome da mãe). Senão, `{ outcome, mother }`:
  - `linkable`: `mother` (`C.PatientRef`) é a mãe encontrada;
  - `mother_missing_birth_date`: `mother` é o cadastro dela, sem data de nascimento;
  - `mother_not_found`, `ambiguous`, `not_eligible`: `mother` nulo.
  - Rótulos prontos: `C.MOTHER_MATCH_OUTCOME_LABELS`.
- **O mock** (`@/mocks/patients/data`, `createPatientsMock`) aplica a mesma regra da API. Para montar casos nos testes,
  ponha pessoas na massa com `getPatientStore().people.push(emptyPerson({...}))` (veja o `describe` "As mães já
  cadastradas como responsáveis (ADR-0040)" em `tests/patients/data.test.ts`).
- **Ligar como mãe** pela rota de sempre: `api.linkGuardian(patientId, { guardianId, relationship: "mother",
  isLegal: true, isFinancial: true })`.

## O que fazer

### 1. O cartão "Mães como responsáveis legais" em Importar planilhas

Novo `features/admin/imports/mother-links-card.tsx`, mostrado em `imports-page.tsx` dentro de `ImportsContent` (só
para quem tem `admin.data.import` de rede, como hoje), depois dos cartões das planilhas.

- **Título:** "Mães como responsáveis legais". **Texto curto:** "Para os menores sem responsável legal, procura a mãe
  pelo nome entre os cadastrados e liga como mãe, responsável legal e financeira. Homônimos não são ligados."
- **"Conferir"** carrega a prévia (não carregue sozinho ao abrir a página: a procura passa por todos os cadastros).
  Enquanto carrega, "Conferindo os cadastros…" (`role="status"`).
- **A prévia:** os números, com `Intl.NumberFormat("pt-BR")` (use `number` de `./import-summary`):
  - "Menores sem responsável legal: N";
  - "Mãe cadastrada encontrada: N" (destaque: é o que será ligado);
  - "Mãe ainda não cadastrada: N";
  - "Mais de um cadastro com o nome da mãe: N";
  - "Cadastro da mãe sem data de nascimento: N";
  - "Cadastro com o nome da mãe que não pode ser responsável: N";
  - "Sem o nome da mãe: N";
  - "Conferido às HH:MM" (fuso da unidade ativa, como as outras telas).
  - Uma linha explica o resto: "Os demais são ligados no cadastro de cada menor, no balcão."
- **"Ligar N mães"** (N = `linkable`; desabilitado com 0, e então "Nenhuma mãe a ligar agora.") abre a confirmação
  (o mesmo padrão de `import-confirmation.tsx`): "Ligar N mães como responsáveis legais e financeiras? Cada vínculo
  fica no histórico do cadastro e pode ser encerrado depois." Botões "Ligar" e "Voltar".
- **Ao ligar:** gere a chave uma vez por clique e reuse-a se a pessoa tentar de novo depois de um erro de rede. Botão
  com carregamento; nada de clique duplo.
  - **Sucesso:** "N mães ligadas." (+ "N puladas porque o cadastro mudou." quando `skipped > 0`), e a prévia passa a
    ser a `preview` da resposta. Se `preview.linkable` > 0 (acima de 1.000 por vez), o botão volta com o novo número.
  - **`patient.mother_links_changed`:** a mensagem do catálogo e a prévia é recarregada sozinha (nada foi ligado).
  - **Outros erros:** a mensagem do catálogo, com "Tentar de novo".
- **Nada de nomes, CPF ou telefone** no cartão (a API não manda).

### 2. A sugestão no cadastro do menor

Novo `features/patients/mother-suggestion.tsx`, mostrado em `detail.tsx` na seção "Responsáveis", **acima** da lista,
quando `p.motherSuggestion` não é nulo e a pessoa pode editar (`patients.write`, como o botão de vincular). Um aviso
com borda (o estilo de aviso de sempre), com o título "Menor sem responsável legal" e, por resultado:

- **`linkable`:** "A mãe do cadastro, {nome da mãe}, está cadastrada." Mostre o nome, a idade (ou "idade não
  informada") e o CPF mascarado (`cpfHint`) da mãe, para a pessoa conferir. Botão **"Ligar como mãe e responsável
  legal"** → `api.linkGuardian(p.id, { guardianId: mother.id, relationship: "mother", isLegal: true, isFinancial:
  true })` e recarrega o cadastro (o mesmo `done` do vincular). Link "Abrir o cadastro da mãe" (`/pacientes/{id}`).
- **`mother_missing_birth_date`:** "O cadastro de {nome da mãe} não tem a data de nascimento. Complete o cadastro dela
  para ligá-la como responsável legal." Link "Abrir o cadastro da mãe".
- **`mother_not_found`:** "A mãe, {p.motherName}, ainda não está cadastrada." Botão **"Cadastrar a mãe"** → abre o
  formulário de vincular responsável (`LinkGuardianForm`) já em "pessoa nova", com o nome completo = `p.motherName`,
  parentesco "Mãe", responsável legal e financeiro marcados. A pessoa completa o resto (nascimento, sexo, telefone,
  CPF) e salva pelo fluxo de sempre (com a conferência de duplicidade).
  - Para isso, `LinkGuardianForm` pode receber valores iniciais opcionais (por exemplo `initial?:
    Partial<C.GuardianLinkRequest>` e o modo "pessoa nova"). Sem eles, ela continua exatamente como hoje.
- **`ambiguous`:** "Há mais de um cadastro com o nome da mãe, {p.motherName}. Escolha a mãe certa com a pessoa." Botão
  **"Escolher a mãe"** → o formulário de vincular em "pessoa já cadastrada", com a busca já preenchida com
  `p.motherName`, se o formulário tiver busca; senão, só aberto com parentesco "Mãe" e legal marcado.
- **`not_eligible`:** "O cadastro com o nome da mãe não pode ser responsável (inativo, menor de idade, outro sexo,
  diferença de idade ou já vinculado). Vincule o responsável certo." Botão "Vincular responsável" (o de sempre).

O nome da mãe no texto é o nome que já está na tela (`p.motherName` ou `mother.displayName`). Nada vai para console,
storage ou URL além do id do cadastro no link.

### 3. O atalho na aplicação de vacina

Em `features/applications/flow.tsx`, abaixo de "Nenhum responsável com vínculo ativo. Atualize o cadastro da pessoa
antes de aplicar.", um link **"Abrir o cadastro para vincular o responsável"** para `/pacientes/{o.patient.personId}`.

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, os contratos nem os E2E
  (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não ligue nada sem a confirmação da pessoa: nem no cartão, nem na sugestão.
- Nenhuma dependência nova.

## Testes (Vitest + Testing Library)

**`apps/web/tests/admin/imports/mother-links.test.tsx`** (o cartão, com o mock `createPatientsMock` no lugar de
`createPatientsData`, como em `tests/patients/screens.test.tsx`):
- "Conferir" mostra os números (sem nenhum nome da massa na tela);
- "Ligar N mães" → confirmação → "N mães ligadas." e a prévia nova com 0 a ligar;
- número mudado (ponha um menor a mais na massa entre a prévia e o "Ligar"): a mensagem do catálogo, nenhum vínculo
  novo e a prévia recarregada com o número novo;
- com 0 a ligar, o botão desabilitado e "Nenhuma mãe a ligar agora.";
- erro de rede seguido de "Tentar de novo" usa a mesma chave (espie `applyMotherLinks`).

**`apps/web/tests/admin/imports/screens.test.tsx`:** a página continua igual e mostra o cartão (mock de
`@/features/patients/data` também aqui, para nada ir à rede).

**`apps/web/tests/patients/mother-suggestion.test.tsx`** (ou em `screens.test.tsx`): cada resultado mostra o texto e a
ação certos; "Ligar como mãe e responsável legal" cria o vínculo e a sugestão some; "Cadastrar a mãe" abre o
formulário com o nome da mãe e "Mãe" preenchidos; sem `patients.write`, nada de sugestão; adulto ou com responsável,
nada de sugestão.

**`apps/web/tests/applications/screens.test.tsx`:** o menor sem responsável mostra o link para o cadastro.

**Acessibilidade:** mensagens com `role="status"` (andamento e sucesso) ou `role="alert"` (erro); a confirmação com
foco no diálogo e de volta no botão ao fechar; a 375 px nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0068-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
