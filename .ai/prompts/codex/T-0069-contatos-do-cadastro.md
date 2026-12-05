# T-0069 — O formulário de cadastro mais simples: sem os consentimentos iniciais, "Endereço" e Contatos com Telefone, WhatsApp e E-mail

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0069.json`.
- **Não há mudança de contrato:** é o 0.43.0. `phones` continua uma lista de até `C.PATIENT_PHONES_MAX` (2)
  `{ number, whatsapp }`, sem números repetidos (`PhoneInputSchema` e `PhoneListSchema`, em
  `packages/contracts/src/patients.ts`).

## O pedido

Pedido do proprietário (05/12/2026). Ele mandou três capturas do formulário de cadastro do paciente, com as palavras:
"exclua essa parte. nao precisa registrar autorizacao. Retire o nome opcional. Em contatos tera: telefone, whatsapp e
e-mail e retire o nome opcional de e-mail".

As três capturas eram:
1. a seção "Consentimentos (opcional)" (Lembretes de vacinação, Ofertas e promoções, Ofertas pelo histórico vacinal,
   cada uma com os canais);
2. o título "Endereço (opcional)";
3. o bloco "Contatos · ao menos um telefone obrigatório", com:
   - "Telefone 1 *";
   - "Telefone 1 tem WhatsApp";
   - "Remover telefone 1" e "Adicionar telefone";
   - "E-mail (opcional)".

## O que fazer

### 1. Sem os consentimentos no cadastro novo

Em `features/patients/form.tsx`:
- **Tire `<InitialConsents …/>`.** O formulário não envia mais `initialConsents` (o campo é opcional no contrato). Tire
  também o que só existia por ele, como o ajuste de `initialConsents` no "Remover responsável".
- **Os consentimentos continuam na página do paciente** (`PatientConsents`, "Consentimentos de comunicação", em
  `detail.tsx`). Não mexa lá.
- **`initial-consents.tsx`:** se ficar sem uso, apague o arquivo e os testes que só existiam para ele. O que for de
  `consent-fields.tsx` e servir à página do paciente fica.

### 2. "Endereço"

Em `form.tsx`, o título "Endereço (opcional)" vira **"Endereço"**. Os campos continuam opcionais como hoje.

### 3. Contatos: Telefone, WhatsApp e E-mail

Em `features/patients/fields.tsx` (o bloco de contatos do `PersonFields`, usado no cadastro do paciente e no do
responsável novo). Se quiser, mova o bloco para um componente novo em `features/patients/contact-fields.tsx`.

**A tela:**
- A legenda **"Contatos"**. Abaixo, uma linha de ajuda:
  - maior de idade: "Informe ao menos o telefone ou o WhatsApp.";
  - menor: "O menor utiliza os telefones dos responsáveis." (como hoje).
- **"Telefone":** um campo, com a máscara de sempre (`phoneMask`) e a ajuda "Com DDD, ou internacional com +".
- **"WhatsApp":** um campo, com a mesma máscara e a mesma ajuda.
- **"E-mail":** sem "(opcional)".
- Nada de "Telefone 1 tem WhatsApp", "Remover telefone" nem "Adicionar telefone".
- Sem asterisco nos dois números: a regra é "ao menos um" para o maior. A API e o contrato continuam conferindo.

**Os dois campos ↔ a lista `phones` do formulário.** O valor enviado continua sendo `phones` (ou
`newGuardian.phones`, `guardians.N.newGuardian.phones`, conforme o prefixo).

- **Para gravar** (a cada mudança, com `shouldDirty`):
  - os dois vazios: `[]`;
  - os mesmos dígitos nos dois: `[{ number, whatsapp: true }]`;
  - senão, nesta ordem, só os preenchidos: `{ number: telefone, whatsapp: false }` e
    `{ number: whatsapp, whatsapp: true }`.
  - Telefone vazio não vai para a API.
- **Para mostrar** (cadastro existente, ou os valores iniciais vindos da sugestão da mãe):
  - o WhatsApp é o primeiro telefone com `whatsapp: true`;
  - o Telefone é o primeiro telefone que não é esse;
  - se só houver um telefone e ele tiver WhatsApp, os dois campos mostram o mesmo número. Assim, salvar sem mexer
    devolve o mesmo `[{ number, whatsapp: true }]`.
- **Nada do que já está gravado se perde.** O máximo é de 2 telefones.
  - O raro caso de dois telefones, ambos com WhatsApp, vira Telefone (o primeiro) e WhatsApp (o segundo).
  - Salvar sem mexer não pode mudar esse cadastro. Só grave a lista nova depois que a pessoa mexer em algum dos dois
    campos.
- **Os erros:**
  - os erros do contrato em `phones.N.number` aparecem no campo que gerou aquele telefone;
  - o da lista ("Telefone repetido" não acontece mais, porque números iguais viram um só) continua no resumo de
    erros do formulário.
- **Os valores iniciais vazios de hoje** (`phones: [{ number: "", whatsapp: true }]` no responsável novo, em
  `form.tsx`, `detail.tsx` e `mother-suggestion.tsx`) não podem virar um telefone vazio enviado. `detail.tsx` e
  `mother-suggestion.tsx` estão fora do escopo: o componente tem de tratar esse valor inicial (mostrar os campos
  vazios e gravar `[]` até a pessoa digitar).

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, os contratos nem os E2E
  (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não mexa nos consentimentos da página do paciente nem nos de Comunicação/CRM.
- Nenhuma dependência nova.

## Testes (Vitest + Testing Library)

Atualize os testes de `tests/patients/**` que usavam "Telefone 1", "tem WhatsApp", "Adicionar telefone",
"E-mail (opcional)", "Endereço (opcional)" ou os consentimentos iniciais. Acrescente:
- cadastro novo sem a seção de consentimentos e sem `initialConsents` no pedido;
- os títulos "Endereço" e "E-mail" sem "(opcional)";
- a gravação de cada caso:
  - só o telefone;
  - só o WhatsApp;
  - os dois diferentes;
  - os dois iguais → um telefone com WhatsApp;
  - os dois vazios → `[]`;
- a exibição de cada caso de um cadastro existente:
  - um sem WhatsApp;
  - um com WhatsApp (o mesmo número nos dois);
  - um de cada;
  - dois com WhatsApp.
- Salvar sem mexer não muda os telefones.
- Maior sem nenhum dos dois: a mensagem de "ao menos um" do fluxo de hoje (do contrato ou da API) aparece.
- O responsável novo (Cadastrar responsável aqui) com os mesmos três campos, e "Cadastrar a mãe" continua abrindo com
  o nome preenchido e sem telefone vazio enviado.

**Acessibilidade:**
- cada campo com rótulo;
- a ajuda ligada por `aria-describedby`;
- os erros com `role="alert"` como nos outros campos;
- a 375 px nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0069-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
