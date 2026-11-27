# T-0026 — Telas do CRM modo A: lista de contatos da recepção (M11)

## Contexto

O **modo A** do CRM é uma tela da unidade em que a Recepção liga ou escreve para a pessoa pelo canal que ela autorizou e registra o resultado. **O sistema não envia nada.** Ver o ADR-0017 e `.ai/architecture/M11-chatbot.md`, seção 3.1.

Decisões do proprietário (22/11/2026):
- **C9:** a pessoa aparece numa unidade só (a do último atendimento);
- **C10:** quem foi alcançado sai das listas por 30 dias;
- **C11:** a Recepção e o Gerente trabalham a lista;
- **C12:** há uma lista à parte para as doses compradas.

**As duas listas:**
- **Doses compradas** (`purchased`): a dose vendida na unidade, ainda a aplicar, que a pessoa já pode tomar pelo calendário. Vale o consentimento de **lembretes**.
- **Oportunidades** (`offers`): a dose que a pessoa já pode tomar e ainda não comprou, com o preço da unidade. Vale a finalidade nova **"Ofertas pelo histórico vacinal"** (`vaccine_history_offers`).

**Importante (jurídico):**
- o **uso** da lista de oportunidades espera o jurídico aprovar o termo dessa finalidade (`.ai/legal/termo-historico-vacinal-minuta.md`);
- sem termo publicado, ninguém consegue autorizar e a lista fica **vazia**: isso é o esperado, não é erro;
- a tela precisa **deixar isso visível** (seção 1).

**Fachada nova `features/crm/data.ts`** (do Claude; importe, não edite). `createCrmData(session)` devolve:

| Operação | Rota | Permissão |
|---|---|---|
| `contactList({ unitId, list, group?, cursor?, limit? })` | `GET /crm/contact-list` | `crm.read`. Ordem: desde quando a dose vale, depois o nome |
| `registerContact({ unitId, personId, list, channel, outcome, groups })` | `POST /crm/contacts` | `crm.contact`. Sem texto livre |
| `history({ unitId, personId?, cursor?, limit? })` | `GET /crm/contacts` | `crm.read`. Do mais novo para o mais antigo |

**Para saber se há termo publicado da finalidade nova:** `features/patients/data.ts` → `consentTerms()` (já existe). Procure o termo com `purpose: 'vaccine_history_offers'` e `status: 'published'`.

**Contratos** (importe de `@sl/contracts`, somente leitura):
- tipos: `CrmContactListPage` (com `evaluatedOn` e `scheduleVersion`), `CrmContactListItem`, `CrmDueLine`, `CrmContactPerson`, `CrmContact`;
- esquema do pedido: `CrmContactCreateRequestSchema`;
- rótulos:
  - do CRM: `CRM_LIST_LABELS`, `CRM_CONTACT_OUTCOME_LABELS`, `CRM_CONTACT_RELATION_LABELS`;
  - do cartão: `VACCINE_CARD_GROUP_LABELS` e os rótulos das doses do cartão (`applications.ts`);
  - dos consentimentos: `CONSENT_CHANNEL_LABELS` e `CONSENT_PURPOSE_LABELS`;
- constantes: `CRM_CONTACT_COOLDOWN_DAYS` (30), `CRM_REACHED_OUTCOMES` e `CRM_LIST_PURPOSE`.

**Problemas:**

| Problema | Quando |
|---|---|
| `crm.not_in_list` (409) | a pessoa saiu da lista (contato recente, autorização retirada ou nada a oferecer): recarregue a lista |
| `crm.channel_not_allowed` (422, campo `channel`) | o canal não está autorizado para a pessoa |
| `validation_failed` em `groups` | a vacina escolhida não está entre as linhas da pessoa |
| `access.forbidden` | sem `crm.contact`: só consulta |

**Regras gerais:**
- escopo `.ai/scope/T-0026.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro, datas `dd/mm/aaaa` e dinheiro `R$ 1.234,56`;
- acessibilidade como nas telas anteriores (teclado, foco visível, contraste e `aria-live` nos avisos);
- sem rolagem horizontal da página em 375, 768 e 1440 px, nos temas claro e escuro;
- toda `page.tsx` do grupo `(app)` segue `apps/web/AGENTS.md` (`requireSession` e `SessionSync`);
- esconder um botão é só UX: a autorização real é da API;
- **LGPD:**
  - nada de CPF;
  - nenhum dado de saúde além das doses a tomar que a lista já traz;
  - nenhum nome, telefone ou e-mail em URL;
  - o filtro por pessoa do histórico vai pelo `personId`.

**Relatório:** `.ai/handoffs/T-0026-codex.md`.

## 1. Lista de contatos (`/crm`)

- **Navegação:** o item "CRM" deixa de ser "em breve" e leva a `/crm` (`crm.read`).
- **Título** "Lista de contatos", da **unidade ativa**.
- **Duas abas:** "Doses compradas" (padrão) e "Oportunidades" (`CRM_LIST_LABELS`).
- **Filtro** pela linha do cartão (`group`, com `VACCINE_CARD_GROUP_LABELS`) e "carregar mais" pelo cursor.
- **Mostre** "Calculada em dd/mm/aaaa" (`evaluatedOn`).
- **Aviso fixo na aba Oportunidades:**
  - **sem termo publicado** de `vaccine_history_offers`: "A lista de oportunidades depende do termo 'Ofertas pelo histórico vacinal'. O texto está com o jurídico. Enquanto ele não for aprovado e publicado em Configurações, ninguém pode autorizar, e a lista fica vazia." Para quem gere as configurações, mostre o link para os termos de consentimento;
  - **com termo publicado:** um aviso curto, "Ofertas só para quem autorizou, pelo canal autorizado. Não insista com quem pediu para não receber."
- **Cada pessoa** (cartão no celular, tabela ou cartão no computador):
  - o nome e a idade ("menor" quando for);
  - **quem atende:**
    - o próprio ou o responsável legal (`CRM_CONTACT_RELATION_LABELS`), com o nome;
    - os telefones (com o selo WhatsApp) e o e-mail que a API trouxe;
    - os **canais autorizados** (`channels`, com `CONSENT_CHANNEL_LABELS`);
  - **as doses**, por linha do cartão: o rótulo da linha, a dose e "pode tomar desde dd/mm/aaaa". Nas **doses compradas**, a venda ("Venda N") e a vacina comprada. Nas **oportunidades**, as vacinas da linha com o preço da unidade;
  - **o último contato** ("dd/mm/aaaa · resultado · canal"), se houver;
  - **Registrar contato** (só com `crm.contact`) e **Histórico** (seção 3).
- **Lista vazia:** "Ninguém para contatar nesta lista hoje." Nas oportunidades sem termo, o aviso acima explica o porquê.

## 2. Registrar contato (diálogo)

**Campos:**
- **Canal:** só os autorizados da pessoa (`channels`).
- **Resultado:** `CRM_CONTACT_OUTCOME_LABELS`.
- **Vacinas de que se falou:** as linhas da pessoa, ao menos uma (`groups`). Já vêm marcadas.
- **Sem campo de texto livre.** Explique: "A conversa não fica no sistema."

**Ao escolher "Não quer mais receber":** peça a confirmação.
- **Texto:** "Isso retira, agora, a autorização desta lista em todos os canais."
- **Qual autorização:** a finalidade que sai é a da lista (`CONSENT_PURPOSE_LABELS[CRM_LIST_PURPOSE[list]]`).
- **Depois:** a pessoa só volta com uma nova autorização, registrada no cadastro.

**Ao gravar:**
- **Resultado que alcançou a pessoa** (`CRM_REACHED_OUTCOMES`): ela sai da lista. Avise: "Sai das listas por 30 dias."
- **Não atendeu ou contato errado:** ela fica, com o último contato atualizado.
- **Não quer mais receber:** ela sai, com o aviso de que a autorização foi retirada (`consentRevoked`).
- **`crm.not_in_list`:** mostre a mensagem e recarregue a lista.

## 3. Histórico (`/crm/historico`)

- Os contatos da unidade (`history`), do mais novo para o mais antigo, com "carregar mais".
- **Cada contato:** data e hora, a pessoa, quem foi contatado (e a relação), a lista, o canal, o resultado, as vacinas (linhas) e o selo "Autorização retirada" quando `consentRevoked`.
- **Pela pessoa:** o botão "Histórico" da lista abre o histórico filtrado (`personId`). O id vai na URL; o nome, nunca.

## 4. Navegação, auditoria e mock

- **`config/navigation.ts`:** "CRM" com os subitens, se o menu tiver: "Lista de contatos" e "Histórico".
- **`features/admin/audit-changes.ts`:** rótulos dos campos de `crm.contact_list_viewed` (`list`, `results`) e de `crm.contact_registered` (`list`, `channel`, `outcome`, `consentRevoked`), com os rótulos das listas, dos canais e dos resultados.
- **`mocks/crm/data.ts`:** `createCrmMock(session)` implementa `CrmData` com as regras da API:
  - **a massa:** algumas pessoas sintéticas em cada lista, um menor com o responsável e uma pessoa só com WhatsApp;
  - **o registro:**
    - só o canal autorizado;
    - só as linhas da pessoa;
    - fora da lista dá `crm.not_in_list`;
  - **depois do registro:** sai por 30 dias com os resultados que alcançam e sai com "não quer mais receber";
  - **o histórico** em ordem;
  - **as oportunidades** vazias quando o mock de pacientes não tem termo publicado de `vaccine_history_offers`; se ele não guardar termos, use um controle de teste.
- **`mocks/session.ts`:** os perfis do mock com `crm.read` e `crm.contact` (Recepção e Gerente) e `crm.read` (Auditor, se já lê tudo).
- **Nos testes,** troque a fachada no próprio arquivo: `vi.mock("@/features/crm/data", …)`.

## 5. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test   # o session-gate.test.ts falha até o Claude incluir `crm` na lista de sessão: é esperado
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente** (em `apps/web/tests/crm/**`):
- **lista:**
  - as duas abas, o filtro por linha e "carregar mais";
  - quem atende (o próprio e o responsável);
  - só os canais autorizados;
  - as doses com "pode tomar desde" e os preços nas oportunidades;
- **aviso do termo:** o aviso das oportunidades com e sem termo publicado;
- **registro:**
  - canal limitado aos autorizados;
  - sem campo de texto;
  - linhas marcadas;
  - a confirmação de "Não quer mais receber";
  - a pessoa sai da lista com o resultado que alcança e fica com "não atendeu";
  - `crm.not_in_list` recarrega;
- **permissões:** sem `crm.contact`, sem o botão; sem `crm.read`, sem o item no menu;
- **histórico:** do mais novo, filtrado pela pessoa, com o selo de autorização retirada.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 6. Critérios de aceite

- A Recepção e o Gerente trabalham as duas listas da unidade ativa e registram o contato, sem texto livre; quem só lê não registra.
- O aviso do termo da finalidade nova aparece na aba Oportunidades, com e sem termo publicado.
- Nenhum CPF, nenhum nome em URL e nenhum dado de saúde além das doses a tomar.
- Telas acessíveis, sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
