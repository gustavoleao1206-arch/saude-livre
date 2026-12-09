# T-0080 — Cadastrar a pessoa sem sair do agendamento

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0080.json`.
- **Não há contrato novo.** O cadastro usa o que já existe: `POST /patients` (`patients.write`), pela fachada
  `createPatientsData(session)` (`src/features/patients/data.ts`), com `create`, `duplicateCheck`, `cpfLookup` e `get`.
  Você faz a tela e os testes dela.

## 1. O problema

O proprietário mandou a captura de "Novo agendamento" › "1. Pessoa" e escreveu: "Nesta tela crie um botao onde o
atendente nao precisa sair da tela para cadastrar o paciente".

Hoje a seção "1. Pessoa" (`src/features/appointments/patient-picker.tsx`) só busca pelo nome (3 letras ou mais) e
lista as pessoas ativas. Se a pessoa não tem cadastro, o atendente sai da agenda, cadastra em "Pacientes › Novo
cadastro" (`/pacientes/novo`) e volta para começar o agendamento de novo.

O `PatientPicker` é usado em dois lugares:
- "Novo agendamento" (`src/features/appointments/new.tsx`);
- o diálogo "+ Encaixe" (`src/features/appointments/agenda/fit-in-dialog.tsx`, dentro de um `Modal`).

Nos dois, o `PatientPicker` fica fora de qualquer `<form>`, e o formulário do agendamento só aparece depois de escolher
a pessoa.

## 2. O que já existe

- **O formulário de cadastro** é `PatientForm` (`src/features/patients/form.tsx`). Sem a prop `patient`, ele cria:
  - consulta do CPF (`CpfLookupSection`), dados pessoais, endereço com CEP e responsáveis (obrigatório para o menor);
  - observações administrativas;
  - conferência de duplicidade antes de salvar (`DuplicateDialog`, em `src/features/patients/shared.tsx`).
  - Ao salvar, hoje faz `router.push('/pacientes/{id}')`. O "Cancelar" é um link para `/pacientes`.
  - Ele não depende de nenhum contexto da página: usa `useSession()`, `usePatients()` e o próprio `FormProvider`.
- **A resposta do cadastro é `C.Patient`**, que estende `C.PatientListItem`. Pode ser passada direto ao
  `onChange` do `PatientPicker`.
- **Quem pode cadastrar:** `patients.write`. Na sessão, `useAppointments().can("patients.write")`. Recepção, Gerente e
  administrador têm. O Aplicador e o Caixa não têm (o Aplicador nem agenda).

## 3. O que fazer

### 3.1 `PatientForm` reaproveitável (`src/features/patients/form.tsx`)

Acrescente uma prop opcional para o uso embutido, sem mudar nada no uso da página (`PatientFormPage`):

```ts
embedded?: {
  initialName?: string;                       // preenche "Nome civil"
  onCreated: (patient: C.Patient) => void;    // no lugar do router.push
  onCancel: () => void;                       // no lugar do link "Cancelar"
  onUseExisting: (id: string) => void;        // usar um cadastro achado na conferência de duplicidade
};
```

Quando `embedded` vem:
- só criação (`patient` ausente). Se as duas vierem, ignore `embedded` ou deixe o tipo impedir;
- **o papel é sempre "Paciente"** (`isPatient: true`). Esconda o seletor "Papel da pessoa": só se agenda para
  paciente;
- `initialName` entra como valor inicial de `fullName` (o campo continua editável);
- **os títulos internos descem um nível** (`h3` no lugar de `h2`), porque o formulário fica dentro da seção "1.
  Pessoa", que já tem `h2`. Inclui "Dados pessoais", "Endereço", "Responsável legal obrigatório"/"Novos
  responsáveis" e os títulos de dentro da `CpfLookupSection`, se ela tiver;
- ao salvar com sucesso, chame `onCreated(saved)` no lugar do `router.push`;
- "Cancelar" vira um botão (`type="button"`) que chama `onCancel`;
- no `DuplicateDialog`, quando os candidatos são da própria pessoa (não de um responsável):
  - troque o link "Abrir" (que tiraria o atendente da tela) por um botão **"Agendar para esta pessoa"**, que chama
    `onUseExisting(candidate.id)`;
  - o botão "É outra pessoa, cadastrar mesmo assim" continua como hoje;
  - para os candidatos de responsável, nada muda ("Usar este cadastro como responsável").
  - Faça isso com uma prop nova e opcional no `DuplicateDialog` (por exemplo `onUsePerson`). Sem ela, o diálogo fica
    exatamente como está.

O resto (validação pelo contrato, `Idempotency-Key` pela fachada, conferência de duplicidade, mãe sugerida,
responsável do menor, mensagens de erro e foco) continua igual nos dois usos.

### 3.2 A seção "1. Pessoa" (`src/features/appointments/patient-picker.tsx`)

- Enquanto não há pessoa escolhida e o atendente tem `patients.write`, mostre o botão **"Cadastrar nova pessoa"**
  (variante `outline`, ícone `UserPlus` do `lucide-react` com `aria-hidden`) logo abaixo do campo "Buscar pessoa
  por nome". Sem a permissão, o botão não aparece.
- Quando a busca termina sem nenhuma pessoa ativa, a mensagem fica: `Nenhuma pessoa ativa encontrada para
  "{termo}".` E, para quem pode cadastrar, uma linha de ajuda: "Se a pessoa ainda não tem cadastro, cadastre aqui
  mesmo, sem sair do agendamento."
- **Ao clicar**, a busca e a lista dão lugar ao formulário, dentro da mesma seção:
  - um título `h3` "Cadastro novo", que recebe o foco (`tabIndex={-1}`), e uma linha: "Preencha o cadastro. Ao
    salvar, a pessoa já fica escolhida para o agendamento.";
  - `<PatientForm embedded={…} />`;
  - `initialName`: o termo da busca, sem espaços nas pontas, só quando tem 3 letras ou mais e nenhum dígito. Um
    termo com números (CPF, telefone) não vai para o nome.
- **`onCreated(patient)`**: feche o formulário, limpe a busca e chame `onChange(patient)`. Mostre num
  `role="status"`: "Cadastro criado. Pessoa escolhida para o agendamento: {displayName}." A seção passa a mostrar a
  pessoa escolhida, como hoje, e a etapa seguinte aparece.
- **`onCancel()`**: volte à busca com o termo que estava digitado e devolva o foco ao botão "Cadastrar nova pessoa".
- **`onUseExisting(id)`**: carregue a pessoa com `patients.get(id)`:
  - ativa: feche o formulário e chame `onChange` com ela;
  - inativa: mantenha o formulário e mostre, num alerta, "Este cadastro está inativo. Reative-o em Pacientes antes
    de agendar.";
  - erro de carregamento: mostre o erro com "Tentar novamente" (o `Loading` de `./shared` serve).
- No "+ Encaixe", o formulário aparece dentro do diálogo, que já rola. Confira que o `DuplicateDialog` abre por cima
  do diálogo do encaixe, recebe o foco e, ao fechar, devolve o foco ao formulário.

### 3.3 O resto

- "Trocar pessoa" continua como hoje e volta à busca.
- O fluxo com `?patientId=` (pessoa já vinculada) não muda.
- Nada de dado de pessoa em `console`, storage ou URL. O termo da busca e o formulário ficam só no estado do
  componente.
- Confira "Novo agendamento" e "+ Encaixe" a 375 px, sem rolagem lateral, e o formulário inteiro navegável pelo
  teclado.

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`, os
  contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não crie um formulário de cadastro "resumido" nem regra nova. O cadastro embutido é o mesmo `PatientForm`, com as
  mesmas validações.
- Nenhuma dependência nova.

## 5. Testes (Vitest + Testing Library)

`tests/appointments/screens.test.tsx` faz um `vi.mock` de `@/features/patients/data` só com a busca e o `get`, a
partir de `state.db.patients`. Acrescente ali o que o `PatientForm` usa (`create`, `duplicateCheck`, `cpfLookup` e o
que mais faltar). O `create` deve pôr a pessoa nova em `state.db.patients` (com o formato do mock da agenda), para o
agendamento seguir com ela.

**Testes novos** (no mínimo):
- com `patients.write`, o botão aparece; numa sessão sem `patients.write` (mas com `appointments.manage`), não;
- a busca sem resultado mostra a mensagem com o termo e a ajuda;
- o clique abre o formulário na própria tela (o `router.push` não é chamado), com o foco no título "Cadastro
  novo", "Nome civil" preenchido com o termo e sem o seletor "Papel da pessoa";
- um termo com dígitos não preenche o nome;
- cadastrar um adulto: o `create` é chamado com `isPatient: true`, a pessoa fica escolhida, a mensagem de status
  aparece e "2. Qual vacina?" é mostrada; agendar em seguida envia o `patientId` novo;
- "Cancelar" volta à busca com o termo e o foco no botão;
- a duplicidade da própria pessoa: "Agendar para esta pessoa" escolhe o cadastro existente; inativo mostra o alerta;
- no "+ Encaixe", o botão abre o formulário dentro do diálogo e o cadastro escolhe a pessoa.

Em `tests/patients/screens.test.tsx`, confira que a página de cadastro continua: com o seletor "Papel da pessoa",
`router.push` para `/pacientes/{id}` ao salvar, o link "Cancelar" para `/pacientes` e o "Abrir" no diálogo de
duplicidade.

**Acessibilidade:**
- botões com nome único;
- títulos na ordem certa (`h2` da seção, `h3` dentro do formulário embutido);
- o foco indo e voltando como descrito;
- as mensagens em `role="status"` ou `role="alert"`;
- 375 px sem rolagem lateral.

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/src/features/patients/**" "apps/web/tests/appointments/**" "apps/web/tests/patients/**"
```

**Relatório:** `.ai/handoffs/T-0080-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
