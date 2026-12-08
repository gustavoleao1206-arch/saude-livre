# T-0077 — Escolher a vacina ao agendar

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0077.json`.
- **O contrato é o 0.52.0** (`packages/contracts/src/appointments.ts`, seção "vacinas para agendar"). A API, a fachada
  (`features/appointments/data.ts`), o mock (`src/mocks/appointments/data.ts`) e a API fictícia dos E2E já estão
  prontos. Você faz a tela e os testes dela.

## 1. O problema

O proprietário escreveu: "No agendamento faltou incluir qual vacina ou vacinas o paciente vai tomar".

A seção "2. Doses" (`src/features/appointments/dose-picker.tsx`) é usada em dois lugares:
- "Novo agendamento" (`new.tsx`);
- o diálogo "+ Encaixe" (`agenda/fit-in-dialog.tsx`).

Hoje ela só oferece:
- **as doses compradas** (`sales.entitlements`);
- **as vacinas com preço vigente na unidade** (`sales.currentPrices`, filtrando `itemKind === "vaccine"`).

Numa unidade sem preços cadastrados, e com uma pessoa sem dose comprada, a lista fica vazia e não há vacina para
escolher. A API sempre aceitou qualquer vacina ativa do catálogo no agendamento: só a tela limitava.

## 2. O que a fachada já dá

`useAppointments()` → `{ api, unitId, session }`. Novo na 0.52.0:

```ts
api.vaccineOptions({ unitId }) // GET /appointments/vaccine-options (appointments.manage)
// → { unitId, items: { vaccineId, name, price: "123.45" | null }[] }
```

- `items` traz **todas** as vacinas ativas do catálogo da rede, já em ordem de nome.
- `price` é o preço vigente na unidade (o da unidade vence o da rede), ou `null` sem preço.
- Quem agenda (`appointments.manage`) tem acesso, inclusive a Recepção, que não lê o estoque.

O mock (`createAppointmentsMock`, `makeAppointmentsStore`) tem três vacinas ativas:

| Vacina | Preço |
|---|---|
| "Vacina de demonstração" | `120.00` |
| "Vacina anual de demonstração" | `95.00` |
| "Vacina de esquema de demonstração" | sem preço |

Os preços ficam em `db.vaccinePrices`, e uma vacina com `active: false` não aparece. `api.nextDoses` continua igual:
cada linha tem `vaccineIds` e `status` (`due` = "já pode tomar"; `upcoming` = "a partir de").

## 3. O que fazer (`dose-picker.tsx`)

### 3.1 Dados
- Em `useDoseOptions`, troque `sales.currentPrices` por `api.vaccineOptions({ unitId })`, com o mesmo `useLoad`, e
  devolva `vaccines` no lugar de `prices`. `sales.entitlements` e `api.nextDoses` continuam.
- O componente não usa mais `sales.currentPrices`. O preço da venda na chegada continua sendo conferido na venda.

### 3.2 A seção
- Título **"2. Qual vacina?"**. Logo abaixo: "Escolha até 10 doses ({n}/10)."
- Mantenha as mensagens de erro de `fields.items` e `fields.patientId` no topo.
- **"Doses já compradas"**: o bloco das doses compradas, como hoje, com os mesmos rótulos e as mesmas regras (pacote
  vencido desabilitado; dose já escolhida desabilitada). Texto vazio: "Nenhuma dose comprada pendente."
- **"Vacinas do catálogo"** (substitui "Vacinas a vender na chegada"):
  - um campo de busca com o rótulo visível **"Buscar vacina"** (`type="search"`). Filtre pelo nome com
    `C.normalizeCatalogName` nos dois lados: sem diferença de maiúsculas nem de acentos;
  - a contagem das vacinas mostradas, num `aria-live="polite"` (ex.: "3 vacinas"; "1 vacina");
  - **as sugeridas pelo cartão primeiro**, com um selo em texto: "Pelo cartão: já pode tomar" ou "Pelo cartão: a
    partir de dd/mm/aaaa". São as que aparecem em `nextDoses.data.items[].vaccineIds`; use a mesma `nextDoseLabel`.
    As outras vêm depois, na ordem da API;
  - um botão por vacina. **Mantenha o nome acessível no formato atual**, porque os E2E dependem dele
    (`^Adicionar {nome} · .+ · A vender$`):
    - com preço: `Adicionar {nome} · {formatMoney(price)} · A vender`;
    - sem preço: `Adicionar {nome} · sem preço na unidade · A vender`;
  - a lista pode ser longa (o catálogo real tem dezenas de vacinas). Dê a ela uma altura máxima, com rolagem só dentro
    da lista, e deixe a busca e a contagem sempre visíveis;
  - estados:
    - carregando e erro com "Tentar novamente" (o `Loading` de `./shared`);
    - catálogo vazio: "Nenhuma vacina ativa no catálogo da rede. Peça ao administrador para cadastrar.";
    - busca sem resultado: `Nenhuma vacina encontrada para "{termo}".`
- O limite de 10 doses continua: com 10 escolhidas, os botões de adicionar ficam desabilitados.

### 3.3 As doses escolhidas
- `SelectedDose` precisa diferenciar a dose comprada da vacina a vender **sem preço**. Hoje a tela decide pelo
  `price`, e uma vacina sem preço apareceria como "Dose comprada". Acrescente `kind: "purchased" | "to_sell"` e deixe
  `price?: string` só para quem tem preço. Ajuste `new.tsx` e `agenda/fit-in-dialog.tsx`, se usarem o tipo.
- O texto de cada dose escolhida:
  - comprada: "{nome} · Dose comprada";
  - a vender com preço: "{nome} · A vender · R$ …";
  - a vender sem preço: "{nome} · A vender · sem preço na unidade", com um aviso logo abaixo:
    **"Sem preço nesta unidade: cadastre o preço antes da chegada, senão a venda não fecha."**
    Use texto e um ícone com `aria-hidden`, não só cor.
- Continue mostrando "Pelo cartão: …" em cada dose escolhida e o "Remover" (com `aria-label` "Remover dose N").
- O corpo enviado à API não muda: `{ entitlementId }` para a comprada e `{ vaccineId }` para a vacina a vender.

### 3.4 O resto
- "Novo agendamento" e "+ Encaixe" usam o mesmo `DosePicker`. Confira os dois, também a 375 px, sem rolagem lateral.
- O detalhe "Próximas doses pelo cartão de vacinas" continua como está.

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`, os
  contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não calcule nem invente preço na tela. Não bloqueie o agendamento por falta de preço.
- Nenhuma dependência nova. Nenhum dado de pessoa em `console`, storage ou URL. O termo da busca fica só no estado
  do componente.

## 5. Testes (Vitest + Testing Library, em `tests/appointments/**`)

`tests/appointments/screens.test.tsx` faz um `vi.mock` de `@/features/sales/data` com um `currentPrices` que dava
`150.00` a todas as vacinas. A lista agora vem do mock da agenda (`api.vaccineOptions`), com os preços da seção 2.
- Ajuste os testes que esperam `R$ 150,00` ou "Vacinas a vender na chegada".
- Remova o `currentPrices` do `vi.mock`, se nada mais o usar.

**Testes novos** (no mínimo):
- a seção "2. Qual vacina?" lista as 3 vacinas do mock. As de preço mostram o valor; a de esquema mostra
  "sem preço na unidade";
- a busca: "ANUAL" e "esquema" (sem acento, em maiúsculas) filtram; um termo sem resultado mostra a mensagem; a
  contagem acompanha;
- a vacina sem preço é adicionada, aparece como "A vender · sem preço na unidade", mostra o aviso, e o agendamento
  envia `{ vaccineId }`;
- com uma pessoa cujo cartão sugere uma vacina, ela vem primeiro e com o selo;
- o catálogo vazio (`db.vaccines = []` ou todas com `active: false`) mostra a mensagem;
- o erro de carregamento mostra "Tentar novamente", que recarrega;
- o "+ Encaixe" também lista a vacina sem preço;
- com 10 doses escolhidas, os botões de adicionar ficam desabilitados.

**Acessibilidade:**
- o campo de busca com rótulo visível;
- botões com nome único;
- a situação em texto;
- foco visível;
- a lista com rolagem navegável pelo teclado;
- 375 px sem rolagem lateral.

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/tests/appointments/**"
```

**Relatório:** `.ai/handoffs/T-0077-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
