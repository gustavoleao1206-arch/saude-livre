# T-0022 — Aba "Cartão de vacinas" na ficha do paciente

## Contexto

**O pedido do proprietário (22/11):** "Ao abrir o cadastro do cliente crie uma aba onde tem o cartão de vacina dele", no modelo do cartão impresso da rede (A4 paisagem, dobrado ao meio).

**O cartão impresso:**
- **Capa:** os dados da pessoa (Nome, CPF, Data de nascimento, Nome da mãe, Nome do pai, Endereço, CEP, Cidade, Estado e Telefone), o logotipo e o título "Cartão de vacinas".
- **Por dentro:** duas grades de espaços coloridos por vacina e dose, por exemplo "Hexavalente / Pentavalente · 1ª dose". Cada espaço tem cinco linhas: **Lab.**, **Lote**, **Dose**, **Data** e **Ass.**

**O que já está pronto (do Claude, contratos 0.9.0; importe, não edite):**
- `VACCINE_CARD_GROUPS`, `VaccineCardGroup` e `VACCINE_CARD_GROUP_LABELS` (`catalog.ts`): as linhas do cartão. A vacina do catálogo tem `cardGroup` (`Vaccine.cardGroup`); `null` = "Outras vacinas".
- `VACCINATION_CARD_PAGES`, `vaccinationCardSlot(key)` e `VACCINATION_CARD_SLOTS` (`vaccination-card.ts`):
  - as duas grades do cartão, em linhas de 7 espaços, na ordem de leitura;
  - cada espaço tem `group`, `label` (por exemplo "1ª dose", "Reforço (4 anos)" ou vazio) e `key`.
- `placeOnVaccinationCard(applications, birthDate)` devolve `{ slots, others }`:
  - `slots`: a aplicação de cada espaço, pela `key`;
  - `others`: as que não cabem no cartão.
  - A regra já tira as estornadas e põe a Hepatite B "Ao nascer" pela idade. **Não refaça a regra na tela.**
- **Dados da aplicação** (`VaccineApplication`, pela fachada `createApplicationsData(session).history(patientId)`):
  - `vaccine.cardGroup`;
  - `product.manufacturer` (Lab.);
  - `lot.number` (Lote);
  - `dose` (`APPLICATION_DOSE_LABELS`);
  - `applied.at` (Data);
  - `applied.name` e `vaccinatorRegistry` (Ass.: nome e "COREN 123456/AL").
- **Catálogo:** `VaccineCreateRequest.cardGroup` (padrão `null`) e `VaccineUpdateRequest.cardGroup` (opcional; `null` remove a linha). A fachada do catálogo (`features/catalog/data.ts`) já repassa o campo: importe, não edite.

**Regras gerais:**
- escopo `.ai/scope/T-0022.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro;
- acessibilidade como nas telas anteriores;
- tablet de 768 px sem rolagem horizontal da página.

**Dado de saúde (LGPD):**
- o histórico é uma leitura auditada: carregue só quando a pessoa abrir a aba;
- nada em URL, console ou storage, nem a aba escolhida;
- o CPF no cartão é sempre o mascarado (`cpfHint`), nunca o completo.

**Relatório:** `.ai/handoffs/T-0022-codex.md`.

## 1. Abas na ficha do paciente (`features/patients/detail.tsx`)

- Duas abas, com o componente `Tabs` de `components/ui/tabs`:
  - **Cadastro**: o que a ficha mostra hoje. É a aba padrão.
  - **Cartão de vacinas**: aparece só para quem tem `applications.read`, em `session.permissions` ou `session.networkPermissions`.
- A aba escolhida fica só no estado do componente.
- A seção atual **Vacinas aplicadas** (`PatientApplications`) sai da aba Cadastro e vai para a aba Cartão de vacinas, abaixo do cartão, como **Histórico de aplicações**.
  - Ela continua com o estorno, a mensagem para quem aplicou ("Quem registrou esta aplicação não pode estorná-la. Peça a outra pessoa autorizada.") e o diálogo "Estornar aplicação".
- **O carregamento:**
  - a primeira abertura da aba carrega o histórico **uma vez**;
  - o cartão e o histórico usam a mesma leitura;
  - mostre a nota "O acesso ao histórico de saúde é registrado na auditoria." e um botão **Atualizar**;
  - depois de um estorno, o cartão se refaz com a lista atualizada, e a dose estornada sai do espaço.

## 2. O cartão na tela

**Dados da pessoa**, como na capa:

| Campo | De onde vem |
|---|---|
| Nome | `displayName` |
| CPF | `cpfHint`; sem CPF, "Ainda sem CPF" |
| Data de nascimento | `birthDate` |
| Nome da mãe | `motherName`, ou "Mãe não declarada" |
| Nome do pai | o vínculo de responsável com `relationship === "father"` e `endedAt === null` (`guardian.displayName`); sem esse vínculo, fica em branco |
| Endereço, CEP, Cidade e Estado | `address` |
| Telefone | o primeiro de `phones` |

**As duas grades**, de `VACCINATION_CARD_PAGES`:
- **Título de cada espaço:** `VACCINE_CARD_GROUP_LABELS[slot.group]` e `slot.label`.
- **Espaço preenchido** (`slots[key]`):
  - Lab.: o fabricante;
  - Lote: o número;
  - Dose: o rótulo;
  - Data: a data da aplicação no fuso da unidade, como no `record.tsx`;
  - Ass.: o nome de quem aplicou e o registro.
- **Espaço vazio:** as cinco linhas em branco; para o leitor de tela, "sem registro".
- **Cores:** cada linha tem a cor do cartão impresso (tabela abaixo), com o texto em azul-marinho `#26395b`. No tema escuro, a tela pode suavizar as cores, mantendo o contraste AA.
- **No tablet** (768 px), o espaço continua legível: a grade pode virar 2 ou 3 colunas, sem rolagem horizontal da página.

**Outras vacinas:** a lista de `others`, com vacina, dose, data, lote, fabricante e vacinador. Sem nenhuma, a seção não aparece.

**Nota pequena:** "As linhas do cartão seguem o modelo impresso da rede e estão a validar pelo responsável técnico."

**Cores das linhas**, tiradas do cartão impresso (aproximadas). Use variáveis CSS, sem espalhar valores pelo código:

| Linha | Cor | Linha | Cor |
|---|---|---|---|
| bcg | `#bbdaa8` | hpv | `#fce9ea` |
| hepatitis_b | `#edb5cb` | zoster | `#a9dcc6` |
| hexa_penta | `#68c7c8` | pneumo23 | `#fff5dc` |
| pneumococcal | `#c1e4ed` | dengue | `#c2da9d` |
| rotavirus | `#f3b291` | rsv | `#a7d3a9` |
| yellow_fever | `#fcee85` | influenza | `#dfe3ef` |
| meningo_acwy | `#fad5a9` | covid | `#e8f1d8` |
| meningo_b | `#fdf5ba` | dtpa_adult | `#fad9d1` |
| hepatitis_a | `#aeb9d4` | campaign | `#fff5dc` |
| mmr | `#f4c5d1` | dtpa_ipv | `#fad9d1` |
| varicella | `#9cd5d3` | fundo e bordas | `#97b8d3` |

## 3. Imprimir o cartão

- O botão **Imprimir cartão** substitui o "Imprimir caderneta" atual.
- Use o padrão do `print.css` que já existe, que esconde o resto do sistema.
- **Página:** `@page { size: A4 landscape }`. Use `print-color-adjust: exact` (e `-webkit-print-color-adjust`) para sair com as cores.
- **Folha 1, a capa:**
  - uma faixa azul-marinho da marca com o logotipo oficial branco (`/brand/saude-livre-marca-branca.png`, o arquivo como está);
  - o título "Cartão de vacinas";
  - os dados da pessoa em linhas, como no impresso.
  - **Sem** as ilustrações do cartão: não temos os arquivos originais.
- **Folhas 2 e 3:** uma grade por folha, com 7 colunas na largura. Espaços vizinhos da mesma linha dividem o título; por exemplo, "Hexavalente / Pentavalente" fica sobre 4 espaços.
- **Folha 4:** "Outras vacinas", só se houver.

## 4. Linha do cartão no catálogo (`features/catalog/catalog.tsx`)

- No cadastro e na edição da vacina, um campo **Linha no cartão de vacinas**, um select com:
  - as opções de `VACCINE_CARD_GROUP_LABELS`;
  - "Outras vacinas (sem linha no cartão)", que vale `null`.
- Na edição, envie `cardGroup` só quando mudar, como os outros campos.
- Mostre a linha na lista e no detalhe da vacina.

## 5. Auditoria e mocks

- **`features/admin/audit-changes.ts`:** o campo `cardGroup` com o rótulo "Linha no cartão de vacinas" e os valores por `VACCINE_CARD_GROUP_LABELS`; `null` vira "Outras vacinas".
- **`mocks/supplies`:** as vacinas com `cardGroup`; cadastro e edição aceitam e devolvem o campo. Para as vacinas SBIm do mock, use a linha do catálogo real:

| Vacina | Linha |
|---|---|
| Hepatite B | `hepatitis_b` |
| Hexavalente e Pentavalente acelular | `hexa_penta` |
| Tríplice bacteriana acelular infantil e Tetravalente acelular com pólio | `dtpa_ipv` |
| dTpa adulto e dTpa com pólio | `dtpa_adult` |
| Rotavírus | `rotavirus` |
| Pneumocócicas conjugadas | `pneumococcal` |
| Meningocócica ACWY | `meningo_acwy` |
| Meningocócica B | `meningo_b` |
| Influenzas | `influenza` |
| Febre amarela | `yellow_fever` |
| Hepatite A | `hepatitis_a` |
| Tríplice viral e Tetraviral | `mmr` |
| Varicela | `varicella` |
| HPV | `hpv` |
| Herpes-zóster | `zoster` |
| Dengue | `dengue` |
| VSR | `rsv` |
| Meningocócica C e Hepatites A e B | `null` |

- **`mocks/applications`:** `vaccine.cardGroup` vem da vacina.
- **Testes que quebram hoje:** os do catálogo, das compras e do estoque falham porque o mock não tem `cardGroup`. Corrija pelo mock, não pelos testes.

## 6. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente:**
- a aba "Cartão de vacinas" não aparece sem `applications.read`;
- o histórico só carrega ao abrir a aba, uma vez;
- um espaço preenchido mostra Lab., Lote, Dose, Data e Ass.;
- uma aplicação estornada não ocupa espaço;
- uma vacina sem linha vai para "Outras vacinas";
- o pai vem do vínculo de responsável;
- o CPF aparece mascarado;
- a versão de impressão tem a capa e as duas grades;
- o catálogo cadastra e edita a linha do cartão, inclusive voltando para "Outras vacinas";
- o rótulo da auditoria.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 7. Critérios de aceite

- A ficha abre na aba Cadastro, e a aba Cartão de vacinas mostra o cartão no modelo da rede, preenchido pelo histórico.
- O histórico só carrega quando a pessoa abre a aba.
- Nenhum dado de saúde em URL, console ou storage, e o CPF sempre mascarado.
- A impressão sai em A4 paisagem, com a capa e as duas grades em cores.
- O catálogo edita a linha do cartão.
- Tela utilizável em 768 px, acessível e em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
