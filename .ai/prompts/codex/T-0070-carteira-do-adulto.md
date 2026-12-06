# T-0070 — A carteira de vacinas do adulto, exatamente como o modelo impresso da rede

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0070.json`.
- **Contratos 0.45.0.** O novo é `packages/contracts/src/vaccination-card-adult.ts`. Leia o arquivo e o teste ao lado:
  importe, não edite.

## O pedido

Pedido do proprietário (05/12/2026), com o PDF do modelo impresso: "melhore a caderneta dos pacientes coloque
exatamente esta".

**O modelo está no repositório:**
- `docs/modelos/carteira-vacinas-adulto.pdf`;
- as prévias `docs/modelos/carteira-vacinas-adulto-frente.png` e `docs/modelos/carteira-vacinas-adulto-verso.png`
  (abra as imagens).

**É uma faixa dobrável, com dois lados:**
- **A frente:**
  - à esquerda, uma grade de **6 colunas**: dTpa/dT, Pneumo, Meningo B, Meningo ACWY, Outras e Outras;
  - à direita, a **capa**: a marca "Saúde Livre · Clínica de Vacinação", "Carteira de Vacinas · Adulto", "Nome:",
    "Data de nascimento:" e um quadro branco de cantos arredondados.
- **O verso:** uma grade de **9 colunas**: Hepatite A, Hepatite B, Tríplice Viral, Varicela, Febre Amarela, Herpes
  Zóster, Dengue, Influenza (Gripe) e HPV.
- **As duas grades** têm uma faixa de título em degradê (turquesa à esquerda, azul-marinho à direita) e **4 linhas**.
  - Cada coluna tem, de cima para baixo, alguns espaços com quatro linhas: "Data / /", "Lote:", "Unid:" e "Ass:".
  - As células que sobram ficam **em branco**.
  - Os espaços de cada coluna estão em `ADULT_VACCINATION_CARD_SIDES[*][*].slots`.

**Hoje** a aba "Cartão de vacinas" da ficha do paciente mostra só o cartão infantil (T-0022: as duas grades de 7
espaços, capa A4 com CPF, mãe, pai, endereço). **Ele continua igual** como o modelo "Infantil".

## O que já está pronto (do Claude, contratos 0.45.0)

- **`VACCINATION_CARD_MODELS`** (`child`, `adult`), `VaccinationCardModel` e `VACCINATION_CARD_MODEL_LABELS`
  ("Infantil" e "Adulto").
- **`defaultVaccinationCardModel(birthDate, today)`:** `adult` a partir de 18 anos; `child` abaixo disso e sem a data
  de nascimento. Para `today`, use `C.localDateTimeOf(new Date(), timezone).date`, com o fuso da unidade ativa (o
  `timezone` que a aba já recebe).
- **`ADULT_VACCINATION_CARD_SIDES`:** as duas grades (frente e verso), cada uma uma lista de `AdultCardColumn`
  (`key`, `title`, `groups`, `ungrouped` e `slots`, de 1 a 4). Há também `ADULT_VACCINATION_CARD_ROWS` (4).
- **`adultCardSlots(column)`:** os espaços da coluna (`AdultCardSlot`: `key` `adult:<coluna>:<n>`, `column` e
  `position`). Há também `adultCardSlot(key)`.
- **`placeOnAdultVaccinationCard(entries)`** → `{ slots, others }`, no mesmo formato de `placeOnVaccinationCard`.
  Use a mesma lista de entradas de hoje: as aplicações mais `C.externalDoseCardEntry` das doses de outro local. **Não
  refaça a regra na tela.**
- **`VaccinationCardTarget`:** o alvo do "Adicionar" pelo espaço vazio, nos dois modelos. Tem estes campos:
  - `title`;
  - `groups` e `ungrouped`, para a escolha da vacina por `C.vaccinationCardTargetAccepts(target, v.cardGroup)`;
  - `vaccineName` e `cardGroup`, para a vacina fora do catálogo;
  - `dose`, a dose sugerida;
  - `atBirth`, para a data sugerida ser a do nascimento.

  Ele vem de `C.vaccinationCardSlotTarget(slot)` no infantil e de `C.adultCardSlotTarget(slot)` no adulto. O
  `vaccinationCardSlotTarget` devolve **exatamente** o que o formulário usa hoje para o infantil (o título "Febre
  Amarela · 2ª dose", a dose de `vaccinationCardSlotDose` e o "Ao nascer").
- **A imagem da capa:** `apps/web/public/brand/carteira-vacinas-adulto-capa.jpg`, 1045 × 975 px. É o recorte da capa do
  PDF, já com a marca, o título e "Nome:" e "Data de nascimento:" com as linhas. As posições são em % da imagem:
  - **a linha do nome:** começa em 16,6 % da esquerda e vai até 91,2 %; a linha fica em 42,4 % do alto;
  - **a linha da data de nascimento:** começa em 37,5 % e vai até 91,1 %; a linha fica em 49,7 % do alto;
  - **o quadro branco:** de 6,3 % a 91,2 % na largura e de 56,4 % a 95,5 % na altura, com cantos arredondados.

  Ele fica **em branco**, como no impresso.

## O que fazer

### 1. O modelo do cartão (`history.tsx` ou `vaccination-card.tsx`)

- Acima do cartão, uma escolha **"Modelo do cartão"** com "Infantil" e "Adulto": `radiogroup` ou dois botões com
  `aria-pressed`, como preferir.
- O padrão vem de `defaultVaccinationCardModel(patient.birthDate, hoje)`.
- A escolha fica **só no estado do componente** (nada em URL nem em storage). Vale para a tela e para a impressão
  ("Imprimir cartão" imprime o modelo escolhido).
- O infantil fica exatamente como hoje.

### 2. A carteira do adulto na tela (novo `adult-vaccination-card.tsx`)

**A capa** (`region` "Capa do cartão", o mesmo nome de hoje):
- a imagem como fundo, na proporção 1045/975;
- o **nome** (`displayName`) sobre a linha do nome e a **data de nascimento** (dd/mm/aaaa) sobre a linha da data, em
  azul-marinho, sem passar do fim da linha (reduza a fonte ou corte com reticências no nome muito longo);
- o quadro branco vazio;
- `alt` da imagem: "Saúde Livre · Carteira de vacinas · Adulto". Para o leitor de tela, os valores com os rótulos
  "Nome" e "Data de nascimento" (por exemplo, um `dl` com o `dt` só para leitores de tela).
- **Sem CPF, mãe, pai, endereço nem telefone:** o modelo do adulto não tem.

**As duas grades,** "Frente" e "Verso", de `ADULT_VACCINATION_CARD_SIDES`:
- **A faixa de título,** com os títulos das colunas em branco e negrito sobre o degradê do modelo. As cores tiradas do
  PDF, da esquerda para a direita, são `#3DC0C2` → `#1890B9` → `#12759F` → `#095586`. Use variáveis CSS, como as cores do
  cartão infantil em `print.css`.
- **4 linhas.** Na coluna, os primeiros `slots` espaços têm as quatro linhas; o resto fica em branco.
- **As bordas** são cinza finas (`#A5A5A5`) e o texto dos rótulos é cinza-escuro, como no modelo.
- **Cada espaço** é um `role="group"` com `aria-label` `"<título> · espaço <n>"`, por exemplo "Influenza (Gripe) · espaço
  1" e "Outras · espaço 1". Ele tem quatro linhas:
  - **Data:** a data da aplicação, no fuso da unidade que aplicou, como no infantil (`ApplicationLines`). Na dose de
    outro local, `appliedOn`.
  - **Lote:** o número do lote. Na dose de outro local, `lotNumber`.
  - **Unid.:** o nome da unidade que aplicou (`application.unit.name`). Na dose de outro local, "Outro local ·
    <placeName ou o rótulo de `EXTERNAL_DOSE_PLACE_LABELS`>".
  - **Ass.:** o vacinador e o registro, como no infantil ("Nome · COREN 123456/AL"). Na dose de outro local, em branco.
- **O nome da vacina** aparece em letra pequena no alto do espaço preenchido, só nas colunas com mais de uma linha do
  catálogo (`column.ungrouped || column.groups.length > 1`, ou seja, Pneumo e as duas Outras): a coluna sozinha não diz
  qual vacina foi.
- **O espaço vazio** mostra as linhas em branco e, para o leitor de tela, "sem registro".
- **Com `onAdd`:** o botão "Adicionar" (`aria-label` "Adicionar dose: <título> · espaço <n>") chama
  `onAdd(C.adultCardSlotTarget(slot))`.
- **"Outras vacinas":** a lista de `others`, como no infantil (mesma aparência). Sem nenhuma, a seção não aparece.
- **A nota pequena:** "A carteira do adulto segue o modelo impresso da rede e está a validar pelo responsável técnico."

**O tamanho da tela:**
- **Em telas largas** (a partir de ~1200 px): a frente como no papel, com a grade à esquerda e a capa à direita, e o
  verso abaixo.
- **Em telas menores:** a grade não cabe com 6 ou 9 colunas. Cada coluna vira um bloco (a faixa com o título e os
  espaços empilhados, sem as células em branco), num arranjo de 2 ou 3 blocos por linha no tablet e 1 no celular. A
  capa fica antes das grades.
- **Nenhuma rolagem lateral da página** a 375, 768 e 1440 px.

### 3. O "Adicionar" pelo alvo (`history.tsx` e `external-doses.tsx`)

- **`ExternalDoseForm` troca a prop `slot?: C.VaccinationCardSlot` por `target?: C.VaccinationCardTarget`:**
  - **as vacinas da escolha** são as ativas com `C.vaccinationCardTargetAccepts(target, v.cardGroup)`;
  - **os valores iniciais:**
    - `vaccineName: target.vaccineName`;
    - `cardGroup: target.cardGroup`;
    - `dose: target.dose`;
    - `appliedOn: target.atBirth ? birthDate : ""`;
  - **a descrição da janela** é `target.title`;
  - **"fora do catálogo":** usa `target.vaccineName` e `target.cardGroup`.
    - Quando `target.groups.length > 1` (Pneumo), mostre um campo **"Linha no cartão"** com as linhas de
      `target.groups` (rótulos de `VACCINE_CARD_GROUP_LABELS`).
    - Nas "Outras" (`target.cardGroup === null`), o nome da vacina começa vazio e a pessoa digita. O `cardGroup` vai
      nulo.
- **O resto do formulário fica como está.** No infantil, o comportamento tem de continuar **idêntico**: os testes de
  hoje (`vaccination-card-add.test.tsx`) passam sem mudar a expectativa. Só mude a forma de montar o alvo.
- **Em `history.tsx`:** `addingSlot` vira o alvo. O cartão infantil chama `onAdd(C.vaccinationCardSlotTarget(slot))`.

### 4. A impressão do adulto (`print.css` e `PrintVaccinationCard`)

- **Página:** A4 paisagem, com cores (`print-color-adjust: exact` e `-webkit-print-color-adjust`), como hoje.
- **Folha 1, a frente:** a faixa com a grade de 6 colunas e a capa à direita.
- **Folha 2, o verso:** a faixa com a grade de 9 colunas.
- **Folha 3, "Outras vacinas":** só se houver.
- **O tamanho do modelo:**
  - a faixa tem **280 × 88 mm**;
  - na frente, a grade ocupa 188 mm e a capa 92 mm; no verso, as 9 colunas iguais ocupam os 280 mm;
  - a faixa de título tem cerca de 15 mm e as 4 linhas são iguais;
  - **a faixa fica no centro da folha**, na horizontal e na vertical. Assim, frente e verso se alinham ao imprimir dos
    dois lados, qualquer que seja o modo de virar a folha;
  - na impressão, sempre a grade como no papel (nunca os blocos da tela pequena).
- **A janela "Imprimir cartão":** a descrição muda com o modelo. No adulto: "A carteira sai em duas folhas (frente e
  verso), no tamanho do modelo impresso, no centro da folha A4. Imprima frente e verso e recorte."
- **A imagem da capa:** espere ela carregar antes do `window.print()`, como já é feito com as imagens.

## O que não fazer

- **Não mude** a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `public/**`, os contratos nem
  os E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- **Não mude a regra do encaixe** (contratos) nem o cartão infantil além da troca do `onAdd` para o alvo.
- **Nenhuma dependência nova.** Sem fontes novas: use a fonte do sistema.

## Dado de saúde (LGPD)

- O histórico continua carregando só quando a pessoa abre a aba, como hoje.
- Nada em URL, console ou storage: nem a aba nem o modelo escolhido.

## Testes (Vitest + Testing Library)

**Atualize os testes de `tests/applications/**` e acrescente:**
- **o modelo padrão:** adulto para 18 anos ou mais; infantil para menor e sem data de nascimento. A troca muda o
  cartão.
- **a capa do adulto:** o nome e a data de nascimento; sem CPF.
- **as duas grades:**
  - os títulos das 6 e das 9 colunas, na ordem;
  - o número de espaços de cada coluna;
  - uma aplicação da rede com a data, o lote, a unidade e o vacinador;
  - uma dose de outro local com "Outro local · …" na Unid.;
  - o nome da vacina na Pneumo e nas Outras;
  - a sobra em "Outras vacinas".
- **o "Adicionar":**
  - no adulto, "Adicionar dose: Pneumo · espaço 2" abre a janela com "Pneumo", as vacinas das duas linhas pneumo e a
    dose D2;
  - nas Outras, o nome vazio e o `cardGroup` nulo;
  - no infantil, tudo como antes.
- **a impressão:** o modelo escolhido vai para a impressão.

**Acessibilidade:**
- a escolha do modelo com rótulo e estado anunciado;
- as grades com cabeçalhos (`th` com `scope`);
- os grupos com nome;
- os botões com nome;
- a 375 px nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0070-codex.md`. Inclua:
- o que mudou;
- as decisões (sobretudo a tela pequena e a impressão);
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
