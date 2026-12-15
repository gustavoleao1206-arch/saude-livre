# T-0089 — A consulta de CPF preenche também o sexo e o e-mail

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0089.json`.
- **Contratos 0.59.0** (ADR-0048, `.ai/decisions/ADR-0048-consulta-de-cpf-preenche-sexo-e-email.md`, seção 3). Leia
  em `packages/contracts/src/patients.ts` o `PatientCpfLookupResultSchema` (campos novos `sex` e `email`) e
  `PATIENT_SEX_LABELS`. Importe, não edite.
- A fachada (`src/features/patients/data.ts`, `cpfLookup`) e a API fictícia (`src/mocks/patients/data.ts`) já estão
  prontas para 0.59.0. Não mexa nelas.

## 1. O pedido

O proprietário pediu em 15/12/2026: "Falta incluir o sexo e o e-mail atualizado".

A consulta (T-0086 e T-0088) já preenche nome civil, data de nascimento, nome da mãe, telefone, WhatsApp e endereço,
com as regras da T-0088 (vazio preenche, igual fica, diferente vai para o diálogo). A mesma resposta passa a trazer:
- `sex`: `"female"`, `"male"` ou `null`. **Nunca** `"not_informed"`;
- `email`: o e-mail já em minúsculas (por exemplo `pessoa.4725@exemplo.test`), ou `null`.

## 2. O que já existe

- **`CpfLookupSection`** (`src/features/patients/cpf-lookup.tsx`), feita na T-0088. Tem:
  - a comparação normalizada (`normalizeText`);
  - os conflitos em `Conflict[]`, com os rótulos de `fieldLabels`;
  - o adiamento dos contatos quando a data está em conflito e uma das datas é de menor (`phonesDeferred`);
  - `mergePhones`, `applyAddress`, `successMessage`, `keepEntered` e `chooseFound`.
  Os testes estão em `tests/patients/cpf-lookup.test.tsx`.
- **Sexo** (`src/features/patients/fields.tsx`, `PersonFields`): o select "Sexo" (`sex`), com as opções de
  `C.PATIENT_SEX_LABELS` (`female` → "Feminino", `male` → "Masculino", `not_informed` → "Não informado"). No cadastro
  novo começa vazio (`undefined`/`null`).
- **E-mail** (`src/features/patients/contact-fields.tsx`, `ContactFields`): o campo "E-mail" (`email`), aberto também
  para menores.
- O cadastro embutido na agenda (T-0080) usa o mesmo `PatientForm`.

**A API fictícia (0.59.0)**, usada nos testes:
- `52998224725` → "Heitor Exemplo Souza", `sex: "male"`, `email: "pessoa.4725@exemplo.test"`, além do que já vinha
  (mãe "Lúcia Teste Simulado", telefones, endereço);
- `11144477735` → "Elisa Fictício da Silva", `sex: "female"`, `email: "pessoa.7735@exemplo.test"`, nascida em
  1974-12-22;
- o sexo acompanha o primeiro nome. O e-mail é sempre `pessoa.` + os 4 últimos dígitos do CPF + `@exemplo.test`;
- começa com `001`: encontrado **sem** mãe, telefones, e-mail e endereço (`email: null`). O **sexo vem**;
- começa com `000`: não encontrado; começa com `999`: fora do ar (como hoje).

## 3. O que fazer

### 3.1 Sexo (`sex`)

- **Vazio:** preenche com o da consulta (`form.setValue("sex", valor, { shouldDirty: true, shouldValidate: true })`).
- **Igual:** não mexe.
- **Diferente**, inclusive "Não informado" já escolhido: é conflito.
  - No diálogo: "Sexo digitado: {rótulo}" e "Sexo da consulta: {rótulo}", com `C.PATIENT_SEX_LABELS`.
  - "Usar os dados da consulta" troca; "Manter o que digitei" mantém.
- `sex: null` na resposta: não mexe.
- **Vale para todas as idades**: o sexo não é contato.

### 3.2 E-mail (`email`)

- **Comparação:** sem os espaços das pontas e sem diferença de maiúsculas.
- **Vazio:** preenche. **Igual:** fica o que a pessoa digitou. **Diferente:** conflito.
  - No diálogo: "E-mail digitado: {valor}" e "E-mail da consulta: {valor}".
- **Menor de idade não recebe o e-mail, como já não recebe os telefones.**
  - Use a mesma decisão que a T-0088 usa para os telefones: a data que fica no formulário, e o adiamento quando a data
    está em conflito e uma das datas possíveis é de menor.
  - Menor: não preencha, não ponha no diálogo e não apague o que já foi digitado.
  - Siga o caminho dos telefones. Generalize o que já existe (`phonesDeferred`, `mergePhones`) em vez de duplicar a
    regra.

### 3.3 Diálogo e mensagens

- **Ordem das linhas no diálogo**, a dos campos: nome civil, nome social, data de nascimento, sexo, nome da mãe,
  telefone, WhatsApp, e-mail, endereço.
- **Ajuda da seção:** **"Digite o CPF e clique em Buscar dados do CPF. O nome, a data de nascimento, o sexo, o nome da
  mãe, os telefones, o e-mail e o endereço vêm preenchidos, e você confere."**
- **Mensagem de sucesso**, com a mesma montagem de hoje:
  - **"Preenchidos pela consulta: {lista}. Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que
    podem estar desatualizados."**;
  - `{lista}`, nesta ordem e com "e" antes do último: "nome", "data de nascimento", "sexo", "nome da mãe", "telefone",
    "WhatsApp", "e-mail", "endereço";
  - exemplo completo: "Preenchidos pela consulta: nome, data de nascimento, sexo, nome da mãe, telefone, WhatsApp,
    e-mail e endereço. Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que podem estar
    desatualizados."
- **Sem telefone, sem e-mail e sem endereço na lista,** a segunda frase continua **"Confira com o documento da
  pessoa."**
- **Menor com telefone ou e-mail na resposta:** a frase do fim passa a ser **"Os telefones e o e-mail do menor ficam
  com os responsáveis."** (no lugar de "Os telefones do menor…"). Nessa lista não entram "telefone", "WhatsApp" e
  "e-mail".
- O resto como hoje:
  - "A data de nascimento não veio: preencha à mão.";
  - "Você manteve o que digitou. Confira com o documento da pessoa." (mais a frase do menor, como hoje);
  - não encontrado, fora do ar, limite, consulta simulada, invalidação por mudança de CPF e resposta atrasada.

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`,
  `src/features/addresses/**`, os contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles,
  escreva no relatório.
- Nada de CPF, nome, e-mail, telefone ou endereço em `console`, storage ou URL. Tudo fica no estado do formulário.
- Não mude as regras para salvar nem crie validação nova.
- Nenhuma dependência nova.

## 5. Testes (Vitest + Testing Library)

Atualize `tests/patients/cpf-lookup.test.tsx`.
- Os objetos `answer` montados à mão precisam dos campos novos (`sex`, `email`). Hoje o
  `pnpm --filter @sl/web typecheck` falha justamente por isso nesse arquivo.
- Atualize as expectativas de texto da ajuda e das mensagens.
- Mantenha os outros testes passando.

**No mínimo, novos:**
- formulário vazio:
  - a consulta preenche o sexo ("Masculino" para `52998224725`) e o e-mail;
  - a mensagem de sucesso completa, como no exemplo de 3.3;
- CPF começando com `001`:
  - o sexo é preenchido e o e-mail fica vazio;
  - a lista tem "nome", "data de nascimento" e "sexo", e a segunda frase é "Confira com o documento da pessoa.";
- sexo:
  - escolhido diferente (por exemplo "Feminino" para `52998224725`): o diálogo mostra "Sexo digitado: Feminino" e
    "Sexo da consulta: Masculino", e as duas escolhas funcionam;
  - "Não informado" escolhido: também vai para o diálogo;
  - escolhido igual: sem diálogo;
- e-mail:
  - digitado igual com maiúsculas e espaços ("  Pessoa.4725@Exemplo.TEST "): sem diálogo, e fica o digitado;
  - digitado diferente: o diálogo mostra os dois, e as duas escolhas funcionam;
- menor:
  - sexo preenchido;
  - e-mail e telefones não preenchidos, e o e-mail já digitado não é apagado;
  - a frase "Os telefones e o e-mail do menor ficam com os responsáveis.";
  - o caso do adiamento: data em conflito e a da consulta de menor;
- a ordem das linhas no diálogo com sexo, mãe, telefone, WhatsApp, e-mail e endereço em conflito;
- o cadastro embutido na agenda (T-0080): a consulta preenche o sexo e o e-mail do mesmo jeito.

Se `tests/appointments/screens.test.tsx` ou `tests/patients/screens.test.tsx` quebrarem por causa da ajuda nova ou dos
campos preenchidos, ajuste só o necessário neles.

**Acessibilidade:**
- o diálogo com título e descrição;
- cada linha legível por leitor de tela;
- mensagens em `role="status"`;
- o foco volta ao botão depois do diálogo;
- 375 px sem rolagem lateral (um e-mail longo quebra a linha).

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"
```

**Relatório:** `.ai/handoffs/T-0089-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
