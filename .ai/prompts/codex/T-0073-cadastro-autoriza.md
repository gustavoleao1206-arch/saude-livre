# T-0073 — O cadastro autoriza a comunicação (sai a seção de consentimentos)

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0073.json`.
- **O contrato é o 0.48.0.** O esquema não mudou: mudou a regra (ADR-0043). A API, as fachadas e os mocks já estão
  prontos. Você só muda as telas e os testes de tela.

## O pedido

O proprietário decidiu em 06/12/2026: "Os consentimentos de comunicação continua no cadastro. Não precisa de
consentimento o paciente ao cadastrar já autoriza". A decisão está em
`.ai/decisions/ADR-0043-cadastro-autoriza-a-comunicacao.md`.
- O formulário de cadastro já não pede consentimento desde 05/12.
- **A regra nova (já na API e nos mocks):** sem registro, a pessoa está autorizada em todos os canais e finalidades. Só
  sai quem pediu para não receber (o "não quer mais receber" do contato do CRM).
- Por isso, a tela não registra mais consentimento nem termo em lugar nenhum.

## O que fazer

### 1. A ficha do paciente (`features/patients/detail.tsx`)

- Tire a seção de consentimentos: o `<PatientConsents … />` da aba do cadastro e o import.
- Apague `features/patients/consents.tsx` e `features/patients/consent-fields.tsx`. Depois do passo 2, nada mais os
  usa; confira com uma busca antes de apagar.
- Textos da inativação e da reativação:
  - na unificação (motivo "duplicado"), troque "Os identificadores ausentes, vínculos e consentimentos compatíveis serão
    unificados." por **"Os identificadores ausentes e os vínculos serão unificados."**;
  - na reativação de um duplicado, troque "Os consentimentos deste cadastro serão revogados; os vigentes estão no
    cadastro correto" por **"Este cadastro não vai receber mensagens; elas seguem pelo cadastro correto."**

### 2. Configurações (`features/admin/settings.tsx`)

- Tire o `<ConsentTerms />` e o import, e apague `features/admin/settings/terms.tsx`.
- A descrição da página passa de "Segurança, limites de uso e termos de consentimento para toda a rede." para
  **"Segurança e limites de uso para toda a rede."**
- O resto da página não muda.

### 3. CRM

- **O aviso das oportunidades** (`OffersNotice`, em `features/crm/contact-list.tsx`):
  - não carregue mais `patients.consentTerms()`;
  - tire o estado de carregando, o erro do termo e o link "Termos de consentimento em Configurações";
  - deixe só o texto fixo **"Ofertas pelo contato do cadastro. Não insista com quem pediu para não receber."**;
  - o `aria-label` do `aside` passa a **"Aviso das oportunidades"**;
  - se `patients` ou `session` deixarem de ser usados ali, tire-os da desestruturação. Não mexa no contexto do CRM.
- **O "não quer mais receber"** (`features/crm/register-contact.tsx`):
  - na confirmação, troque "A pessoa só volta com uma nova autorização, registrada no cadastro." por **"Ela não volta
    para as listas desta finalidade."**;
  - na mensagem de sucesso, troque "A pessoa só volta com uma nova autorização, registrada no cadastro." por **"A pessoa
    não volta para as listas desta finalidade."** O começo ("Autorização retirada: …") fica;
  - os outros textos da confirmação ficam como estão.
- `features/crm/history.tsx` não muda (o selo "Autorização retirada" continua certo). Ele está no escopo só se algum
  teste precisar.

### 4. Testes (Vitest + Testing Library)

- Apague os testes das telas que saíram: `tests/patients/consents.test.tsx` e os de termos em
  `tests/admin/settings.test.tsx`. Os outros testes de Configurações ficam.
- Atualize os testes de tela que quebrarem com as mudanças (`tests/patients/*.test.tsx`, `tests/admin/*.test.tsx`,
  `tests/crm/*.test.tsx`).
- Acrescente:
  - a ficha do paciente sem a seção de consentimentos (nenhum "Consentimentos" nem "Autorizar —");
  - Configurações sem "Termos de consentimento";
  - o aviso das oportunidades com o texto novo, sem o link de Configurações, mesmo para o administrador e mesmo sem termo
    publicado;
  - o texto novo do "não quer mais receber", na confirmação e no sucesso.
- **Não mexa** nos testes dos mocks e da fachada: `tests/crm/mock.test.ts`, `tests/patients/consents-data.test.ts`,
  `tests/patients/data.test.ts` e `tests/api/**` são do Claude e já estão atualizados.

## Regras

- Só os arquivos do escopo. Nada de fachada, mock, contrato, e2e, `src/lib` ou componentes de `components/ui`.
- Acessibilidade e responsividade como no resto (375, 768 e 1440 px, claro e escuro).
- Nada de dado pessoal em URL, `console` ou storage.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0073-codex.md` com:
- o que mudou, por arquivo;
- os arquivos apagados;
- a saída da verificação;
- dúvidas, se houver.
