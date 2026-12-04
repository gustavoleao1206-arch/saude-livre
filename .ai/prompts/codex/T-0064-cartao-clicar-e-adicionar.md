# T-0064 — Cartão de vacinas: clicar no espaço vazio e adicionar a dose

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0064.json`.

## O pedido do proprietário (03/12/2026)

> "Verifique se no cartão de vacina ao cadastrar a vacina aparece o campo só para clicar e adicionar, caso não apareça
> crie essa opção."

Ele é parte do pedido maior "o operador digita o mínimo possível".

**Hoje** (`features/applications/history.tsx`, aba do cartão no paciente):
- a dose de outro local só se registra pelo botão "Registrar dose de outro local";
- o botão abre `ExternalDoseForm` (`external-doses.tsx`), e nele a pessoa busca a vacina numa lista, escolhe a dose, a
  data e o local;
- a grade do cartão (`VaccinationCard`, `vaccination-card.tsx`) mostra os espaços vazios, mas não tem nenhuma ação.

## O que fazer

### 1. "Adicionar" em cada espaço vazio da grade

- **Onde aparece:** em `VaccinationCard`, cada espaço **vazio** da grade (as duas páginas, `C.VACCINATION_CARD_PAGES`)
  ganha um botão pequeno com o texto visível **"Adicionar"**.
  - **Nome acessível:** "Adicionar dose: {linha} · {título do espaço}", por exemplo "Adicionar dose: Hepatite B · 2ª
    dose". Nos espaços sem título, só a linha.
  - **Quem vê:** só aparece quando a tela passa `onAdd`. O `history.tsx` passa `onAdd` só com `canWrite` (a mesma regra
    do botão "Registrar dose de outro local").
- **Na impressão (`PrintVaccinationCard`), nunca:** a impressão não passa `onAdd`. Esconda também o botão no
  `print.css` (`@media print`), por garantia.
- **Os espaços ocupados** continuam como hoje, sem botão.
- **O botão não muda o layout do impresso.** No impresso, o espaço vazio continua em branco, com as linhas Lab., Lote,
  Dose, Data e Ass. Na tela, o botão fica dentro do espaço, sem cortar texto a 375 px.

### 2. O formulário abre preenchido

`ExternalDoseForm` recebe uma propriedade opcional `slot?: C.VaccinationCardSlot` e a data de nascimento da pessoa
(`patient.birthDate`). Com `slot`:

- **Título do diálogo:** "Adicionar dose ao cartão". A descrição diz a linha e o espaço, por exemplo "Hepatite B ·
  2ª dose".
- **Vacina:** use as vacinas **ativas** do catálogo com `cardGroup === slot.group`.
  - **Uma só:** ela já vem escolhida.
  - **Várias** (por exemplo, Hexavalente e Pentavalente, ou as marcas da influenza): a lista mostra só essas, para um
    clique, e a busca continua valendo.
  - **Nenhuma:** já vem "Vacina fora do catálogo", com o nome igual ao rótulo da linha
    (`C.VACCINE_CARD_GROUP_LABELS[slot.group]`) e a linha do cartão igual a `slot.group`.
  - A pessoa pode trocar a vacina.
- **Dose:** `C.vaccinationCardSlotDose(slot)` (contratos 0.39.1), editável.
- **Data da aplicação:** vazia, e o foco vai para ela, porque é o único dado que o operador precisa digitar. No espaço
  "Ao nascer" (`slot.atBirth`), vem com a data de nascimento, quando houver.
- **Local:** "Rede pública" (`public_network`). **Origem:** "Cartão de vacinas" (`vaccination_card`). Os dois são o
  padrão de hoje e continuam editáveis.
- Sem `slot`, o formulário fica exatamente como hoje (o botão "Registrar dose de outro local" continua).
- Ao salvar, o fluxo de hoje: `api.recordExternalDose`, recarregar o histórico e fechar. A dose aparece no espaço pelo
  encaixe de sempre (`C.placeOnVaccinationCard`). **Não** grave nada além disso e não mude a fachada.

### 3. O que não fazer

- **Nenhum botão de envio ao DataSUS.** A dose de outro local **nunca** vai para a RNDS (decisão L9,
  `.ai/architecture/M08-datasus.md`): o registro oficial é de quem aplicou. As aplicações da rede continuam com o envio
  automático e a seção "Envio oficial (RNDS)", sem mudança.
- Nada de dado de saúde em URL, console ou storage.

## Testes (Vitest + Testing Library, com os mocks de sempre)

Em `apps/web/tests/applications/vaccination-card-add.test.tsx`:
- **Com `applications.write`:** a grade mostra "Adicionar" só nos espaços vazios, com o nome acessível certo. Os
  ocupados não têm botão.
- **Sem `applications.write`:** nenhum "Adicionar".
- **O caminho completo:**
  - clicar em "Adicionar dose: Hepatite B · 2ª dose" abre "Adicionar dose ao cartão" com a vacina da linha
    escolhida, a dose "2ª dose" e o foco na data;
  - digitar só a data e salvar chama o registro com a vacina, a dose, o local e a origem certos;
  - depois de salvar, o espaço passa a mostrar a dose.
- **Linha com várias vacinas:** a lista mostra só as da linha.
- **Linha sem vacina no catálogo:** vem "Vacina fora do catálogo", com o nome e a linha.
- **"Ao nascer":** vem com a data de nascimento.
- **A impressão** não tem nenhum "Adicionar".
- **Os testes que já existem** (`vaccination-card.test.tsx`, `external-doses.test.tsx`, `screens.test.tsx`) continuam
  passando. Ajuste só o que o comportamento novo exige.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0064-codex.md`, com o que mudou, as decisões, os comandos com o resultado e o que ficou
para o Claude (E2E e revisão visual).
