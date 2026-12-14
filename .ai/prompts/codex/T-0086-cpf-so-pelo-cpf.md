# T-0086 — Consulta do CPF só pelo CPF, preenchendo o nome e a data de nascimento

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0086.json`.
- **Contratos 0.56.0** (ADR-0046, `.ai/decisions/ADR-0046-consulta-de-cpf-pela-assertiva.md`, seção 1). Leia em
  `packages/contracts/src/patients.ts` o bloco "consulta de CPF": `PatientCpfLookupRequestSchema`,
  `PatientCpfLookupResultSchema`, `CpfLookupSourceSchema`. Importe de `@sl/contracts`, não edite.
- A fachada (`src/features/patients/data.ts`, `cpfLookup`) e a API fictícia (`src/mocks/patients/data.ts`) já estão
  prontas para 0.56.0. Não mexa nelas.

## 1. O pedido

O proprietário contratou a Assertiva no lugar do Serpro e decidiu em 14/12/2026: "Na tela, buscar só pelo CPF. O
nome e a data de nascimento vêm preenchidos, e a data continua obrigatória para salvar."

A Assertiva aceita só o CPF e devolve o nome e a data de nascimento. Ela não devolve o nome social nem a situação do
CPF na Receita.

## 2. O que já existe

- **A seção "Comece pelo CPF"** é `CpfLookupSection` (`src/features/patients/cpf-lookup.tsx`). Ela aparece só no
  cadastro novo (`PatientForm` sem `patient`, em `src/features/patients/form.tsx`), também no cadastro embutido na
  agenda (T-0080, `embedded`, com `headingLevel={3}`).
- Hoje a seção tem o campo "CPF", o campo "Data de nascimento" (obrigatório quando `birthRequired`), a caixa "Ainda
  sem CPF" (menor) e o botão "Buscar dados do CPF". O botão só habilita com o CPF **e** a data válidos, e a consulta
  envia os dois.
- Ao responder, ela preenche "Nome civil" e "Nome social". Se a pessoa já digitou um nome diferente, abre o diálogo
  "Substituir o nome digitado pelo nome da consulta?" (`PatientDialog`, de `./shared`).
- Mudar o CPF, a data, "Ainda sem CPF" ou o documento estrangeiro apaga o resultado e invalida a consulta em
  andamento (o `watch` com `request.current.id`).
- `matched: false` mostra hoje "O CPF e a data de nascimento não conferem…". `situation` diferente de `regular`
  mostra um aviso. `source: "simulated"` mostra "Consulta simulada (ambiente de testes, dados fictícios)."

**A API fictícia (0.56.0)**, usada nos testes:
- CPF começando com `999`: `patient.cpf_lookup_unavailable` (erro);
- CPF começando com `000`: `matched: false`, com tudo `null`;
- qualquer outro CPF válido: `matched: true`, um nome fictício, `birthDate` fictícia (`AAAA-MM-DD`), `socialName:
  null`, `situation: null`, `source: "simulated"`. Exemplo: `52998224725` → "Heitor Exemplo Souza", `1988-11-20`.

## 3. O que fazer (`cpf-lookup.tsx`)

### 3.1 Buscar só com o CPF

- O botão "Buscar dados do CPF" habilita só com o CPF válido: `C.PatientCpfLookupRequestSchema.safeParse({ cpf })`.
  A data deixa de ser exigida para buscar.
- A consulta envia **só `{ cpf }`**. Nunca envie a data, mesmo que esteja preenchida (minimização, ADR-0046).
- Logo abaixo do título da seção, uma linha de ajuda (`text-sm text-muted-foreground`): **"Digite o CPF e clique em
  Buscar dados do CPF. O nome e a data de nascimento vêm preenchidos, e você confere."**
- Os campos continuam na mesma ordem: "CPF" e depois "Data de nascimento", os dois na seção. A data continua
  editável e obrigatória quando `birthRequired`, como hoje.
- O resultado e a consulta em andamento são invalidados **só** quando mudam o CPF, "Ainda sem CPF" ou o documento
  estrangeiro. **Mudar a data não invalida mais** (ela deixou de ser entrada da consulta e passou a ser preenchida
  por ela).

### 3.2 Preencher o nome e a data

Quando a consulta responde `matched: true`:
- Para "Nome civil" (`fullName`), "Data de nascimento" (`birthDate`) e "Nome social" (`socialName`, que hoje vem
  `null`), compare o valor do formulário (sem espaços nas pontas) com o da consulta:
  - campo vazio, ou igual ao da consulta: preencha na hora (`setValue` com `shouldDirty` e `shouldValidate`);
  - valor da consulta `null`: não mexa no campo;
  - campo com um valor diferente: é um **conflito**. Não troque sem a escolha da pessoa.
- **Sem conflito**, mostre no `role="status"`:
  - com a data: **"Nome e data de nascimento preenchidos pela consulta. Confira com o documento da pessoa."**
  - com `birthDate: null`: **"Nome preenchido pela consulta. A data de nascimento não veio: preencha à mão."**
- **Com conflito**, os campos sem conflito já ficam preenchidos, e abre o diálogo (`PatientDialog`):
  - título: **"Usar os dados da consulta?"**
  - descrição: **"O que você digitou é diferente do que a consulta encontrou. Escolha o que fica no cadastro."**
  - uma linha por campo em conflito, com o digitado e o da consulta. A data em `dd/mm/aaaa` (`formatDate` de
    `@/lib/format`):
    - "Nome civil digitado: {valor}" e "Nome civil da consulta: {valor}";
    - "Data de nascimento digitada: {dd/mm/aaaa}" e "Data de nascimento da consulta: {dd/mm/aaaa}";
    - "Nome social digitado: {valor}" e "Nome social da consulta: {valor}" (só se houver).
  - botões: **"Manter o que digitei"** (`variant="outline"`) e **"Usar os dados da consulta"**.
    - "Usar os dados da consulta" troca todos os campos em conflito e mostra a mensagem de sucesso acima.
    - "Manter o que digitei" (e fechar o diálogo) não troca nada e mostra no `role="status"`: **"Você manteve o que
      digitou. Confira com o documento da pessoa."**
  - Ao fechar, o foco volta ao botão "Buscar dados do CPF".
- Quando o diálogo fica aberto e a pessoa muda o CPF, o diálogo fecha e nada é trocado (a invalidação de 3.1).

### 3.3 Não encontrado, fora do ar e o resto

- `matched: false`: **"CPF não encontrado na consulta. Confira o número ou preencha à mão."** Nada é alterado.
- Erro (`patient.cpf_lookup_unavailable`, limite de uso etc.): como hoje, a mensagem do catálogo em `role="alert"` e
  "Você pode continuar preenchendo o cadastro à mão."
- `situation` não nula: mantenha o aviso de hoje (a Assertiva manda `null`, então ele não aparece; o código fica
  para outro fornecedor).
- `source: "simulated"`: mantenha a linha "Consulta simulada (ambiente de testes, dados fictícios)."
- Menor com "Ainda sem CPF" e estrangeiro sem CPF: sem campo de CPF nem botão, como hoje. A data continua.
- Carregando: o botão com `loading` e "Buscando dados do CPF…", sem clique repetido, como hoje. Resposta atrasada de
  um CPF que já mudou é descartada.

### 3.4 Salvar

Nada muda nas regras para salvar: o esquema do contrato continua exigindo a data de nascimento do paciente e do
responsável. Se a consulta não trouxe a data e a pessoa não preencher, o erro de sempre aparece no campo "Data de
nascimento" ao salvar.

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`, os
  contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Nada de CPF, nome ou data em `console`, storage ou URL. Tudo fica no estado do formulário.
- Não crie regra nova de validação nem mude o que é obrigatório para salvar.
- Nenhuma dependência nova.

## 5. Testes (Vitest + Testing Library)

Reescreva `tests/patients/cpf-lookup.test.tsx` para o comportamento novo. Ele já tem o `vi.mock` da fachada com
`spies.lookup` e a API fictícia por trás. O objeto `answer` precisa do campo `birthDate` (0.56.0); hoje o
`pnpm --filter @sl/web typecheck` falha justamente por isso nesse arquivo.

**No mínimo:**
- o botão habilita só com o CPF válido, sem a data; CPF inválido mantém desabilitado; nada é consultado ao digitar;
- a consulta é chamada com **exatamente** `{ cpf: "<11 dígitos>" }` (sem `birthDate`), também quando a data já está
  preenchida;
- campos vazios: "Nome civil" e "Data de nascimento" preenchidos com o da consulta, e a mensagem de sucesso;
- `birthDate: null` na resposta: só o nome preenchido, a data intacta, e a mensagem "Nome preenchido pela consulta…";
- nome digitado diferente: o diálogo mostra os dois nomes; "Manter o que digitei" não troca e mostra a mensagem;
  "Usar os dados da consulta" troca;
- data digitada diferente: o diálogo mostra as duas datas em `dd/mm/aaaa`; a escolha funciona como no nome;
- nome igual ao da consulta e data vazia: sem diálogo, a data preenchida;
- `matched: false` (CPF começando com `000`, pela API fictícia): a mensagem "CPF não encontrado…", nada alterado;
- fora do ar (CPF começando com `999`): o alerta e a frase "Você pode continuar preenchendo o cadastro à mão.";
- mudar a data depois da consulta **não** apaga a mensagem de resultado; mudar o CPF apaga;
- resposta atrasada descartada depois de mudar e restaurar o **CPF**;
- menor "Ainda sem CPF" e estrangeiro: sem botão;
- paciente sem data (a consulta devolveu `birthDate: null` e ninguém preencheu): salvar mostra o erro no campo "Data
  de nascimento" e não chama o `create`;
- a ajuda da seção aparece; o foco volta ao botão depois do diálogo.

Se `tests/appointments/screens.test.tsx` ou `tests/patients/screens.test.tsx` quebrarem por causa do campo novo
`birthDate` ou da troca de texto, ajuste só o necessário neles.

**Acessibilidade:** botões com nome único, mensagens em `role="status"` ou `role="alert"`, o diálogo com título e
descrição, o foco indo e voltando, 375 px sem rolagem lateral.

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"
```

**Relatório:** `.ai/handoffs/T-0086-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
