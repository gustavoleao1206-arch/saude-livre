# T-0025 — Novo cadastro: CPF e nascimento primeiro, com a consulta de CPF

## Contexto

O proprietário pediu (21/11): "na tela de novo cadastro o cpf vem primeiro tendo em vista que os campos serão atualizados automaticamente". A API está pronta (ADR-0012). Fora de produção, ela usa uma consulta **simulada**, com dados fictícios. A consulta real, pelo Serpro, entra depois do contrato.

**Fachada `features/patients/data.ts`** (do Claude; importe, não edite):
- `cpfLookup({ cpf, birthDate })` → `PatientCpfLookupResult` `{ matched, fullName, socialName, situation, source }`. Precisa de `patients.write`.
- Nada é guardado pela consulta: só o que a pessoa salva no cadastro.
- **Problemas:**
  - `patient.cpf_lookup_unavailable` (503): a consulta está desligada ou fora do ar, e o cadastro segue à mão;
  - `patient.usage_limit_reached` (429): o limite próprio acabou (20 por hora e 100 por dia, por pessoa).
- **Contratos:** `CPF_SITUATION_LABELS`, `PatientCpfLookupRequestSchema` e `PatientCpfLookupResultSchema`.

**Regras gerais:**
- escopo `.ai/scope/T-0025.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet de 768 px.

**LGPD:**
- o CPF e o resultado ficam só no estado do componente;
- nada em URL, console ou storage;
- nenhuma consulta automática a cada tecla.

**Relatório:** `.ai/handoffs/T-0025-codex.md`.

## 1. Ordem do formulário de novo cadastro (`features/patients/form.tsx` e `fields.tsx`)

- **No cadastro novo**, a primeira seção é "Comece pelo CPF", com:
  - o **CPF** e a **Data de nascimento**, lado a lado no tablet;
  - o botão **Buscar dados do CPF**.
- Os outros campos vêm depois, na ordem de hoje.
- **Na edição** de um cadastro existente, a ordem não muda e não há consulta.
- **Sem CPF:** a opção que já existe ("ainda sem CPF", `cpfPending`) continua funcionando e esconde a consulta.

## 2. A consulta

- **O botão** fica ativo só com o CPF válido (os dígitos verificadores, pelo esquema do contrato) e a data preenchida.
  - Enquanto consulta, ele mostra o carregamento.
  - Nada é consultado sozinho, a cada tecla ou ao sair do campo: só no clique.
- **Resultado `matched: true`:**
  - preenche o **Nome civil** e o **Nome social**, quando vier;
  - se o nome já tiver sido digitado e for diferente, pergunta antes: "Substituir o nome digitado pelo nome da consulta?", com **Substituir** e **Manter o meu**;
  - mostra a **situação do CPF** (`CPF_SITUATION_LABELS`). Fora de `regular`, um aviso: "Situação do CPF na Receita: {situação}. Confira os documentos da pessoa.";
  - com `source === "simulated"`, uma nota pequena: "Consulta simulada (ambiente de testes, dados fictícios)."
- **Resultado `matched: false`:** "O CPF e a data de nascimento não conferem. Confira os dois ou preencha à mão." Os campos não mudam.
- **503 e 429:** o `detail` no topo da seção, e o formulário continua utilizável à mão.
- **O resultado anterior se apaga** quando o CPF ou a data mudam.
- **A checagem de duplicidade** que já existe continua como está.

## 3. Mock e testes

- **`mocks/patients`:** `cpfLookup` com as mesmas regras da consulta simulada da API:
  - CPF começando com `999` → `patient.cpf_lookup_unavailable`;
  - data de nascimento terminando em `-01-01` → `matched: false`;
  - CPF começando com `000` → `situation: "suspended"`;
  - os outros → `matched: true`, `situation: "regular"`, `source: "simulated"` e um nome fictício que depende dos dígitos.
- **Comandos:**

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

- **Testes de componente:**
  - a ordem (CPF e nascimento primeiro, só no cadastro novo);
  - o botão inativo sem CPF válido ou sem data;
  - o preenchimento do nome;
  - a pergunta antes de substituir;
  - CPF suspenso com o aviso;
  - "não conferem";
  - indisponível, com o formulário à mão;
  - nenhuma consulta sem clique.
- Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 4. Critérios de aceite

- O novo cadastro começa pelo CPF e pela data de nascimento, e a consulta preenche o nome.
- Toda falha deixa o cadastro seguir à mão.
- Nada em URL, console ou storage.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
