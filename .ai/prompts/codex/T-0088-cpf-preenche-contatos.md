# T-0088 — A consulta de CPF preenche também a mãe, os telefones e o endereço

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0088.json`.
- **Contratos 0.58.0** (ADR-0047, `.ai/decisions/ADR-0047-consulta-de-cpf-preenche-mae-telefones-e-endereco.md`,
  seção 3). Leia em `packages/contracts/src/patients.ts` o `PatientCpfLookupResultSchema` (campos novos `motherName`,
  `phones` e `address`), o `PhoneSchema` e o `AddressSchema`. Use também `C.formatPhone`, `C.formatCep` e
  `C.onlyDigits` de `@sl/contracts`. Importe, não edite.
- A fachada (`src/features/patients/data.ts`, `cpfLookup`) e a API fictícia (`src/mocks/patients/data.ts`) já estão
  prontas para 0.58.0. Não mexa nelas.

## 1. O pedido

O proprietário pediu em 15/12/2026: "Quando digitar o cpf deverá também cadastrar o nome da mae os dados telefonicos e
endereco mais recente".

A consulta (T-0086, ADR-0046) já preenche o nome civil e a data de nascimento. A mesma resposta passa a trazer:
- `motherName`: o nome da mãe, ou `null`;
- `phones`: até dois `{ number, whatsapp }`, com `number` em E.164 (`+5582999990000`). No máximo um com
  `whatsapp: false` (o "Telefone") e um com `whatsapp: true` (o "WhatsApp"). Lista vazia quando não há;
- `address`: `{ postalCode, street, number, complement, district, city, uf }` (cada um pode ser `null`; o CEP vem só
  com os 8 dígitos), ou `null`.

Os textos da Assertiva costumam vir em maiúsculas e sem acento (por exemplo "RUA FICTICIA", "CENTRO"). Mostre como
vierem.

## 2. O que já existe

- **`CpfLookupSection`** (`src/features/patients/cpf-lookup.tsx`): o botão "Buscar dados do CPF" consulta só com o
  CPF. Para `fullName`, `birthDate` e `socialName`: campo vazio é preenchido; valor diferente vira conflito no
  `PatientDialog` "Usar os dados da consulta?", com "Manter o que digitei" e "Usar os dados da consulta". Os textos e o
  foco que voltam ao botão estão prontos e testados em `tests/patients/cpf-lookup.test.tsx`.
- **Nome da mãe** (`src/features/patients/fields.tsx`, `PersonFields`): o campo "Nome da mãe" (`motherName`) some
  quando "Mãe não declarada" (`motherUndeclared`) está marcada. Marcar a caixa limpa o nome.
- **Telefone e WhatsApp** (`src/features/patients/contact-fields.tsx`, `ContactFields`): os dois campos da tela viram a
  lista `phones` do formulário (`serializePhones`: o telefone com `whatsapp: false` e o WhatsApp com `whatsapp: true`;
  o mesmo número nos dois vira um só item com `whatsapp: true`). `displayPhones` faz o caminho inverso. Um
  `form.setValue("phones", …)` atualiza os dois campos, porque a tela recalcula a projeção quando a lista muda.
- **Endereço** (`src/features/patients/form.tsx`): `address.postalCode` (o campo do CEP, `CepLookupField`),
  `address.street`, `address.number`, `address.complement`, `address.district`, `address.city` e `address.uf`.
  A consulta do CEP (`src/features/addresses/cep-lookup.tsx`) **só começa por evento da pessoa**: `setValue` não a
  dispara. Não mude isso.
- O cadastro embutido na agenda (T-0080) usa o mesmo `PatientForm`, com a mesma seção de endereço.

**A API fictícia (0.58.0)**, usada nos testes:
- `52998224725` → "Heitor Exemplo Souza", `1988-11-20`, mãe "Lúcia Teste Simulado", telefone `+558233334725`,
  WhatsApp `+5582999994725`, endereço `{ postalCode: "57000000", street: "Rua Fictícia do Teste", number: "30",
  complement: null, district: "Bairro Simulado", city: "Maceió", uf: "AL" }`;
- todo CPF válido que não começa com `000`, `001` ou `999`: a mesma regra (mãe, `+55823333` e `+558299999` seguidos
  dos 4 últimos dígitos do CPF, endereço em Maceió);
- começa com `001`: encontrado **sem** mãe, telefones e endereço (`null`, `[]`, `null`);
- começa com `000`: não encontrado; começa com `999`: fora do ar (como hoje).

## 3. O que fazer

### 3.1 Comparar

Para todo campo de texto, "igual" quer dizer igual depois de tirar os espaços das pontas, juntar os espaços repetidos e
ignorar maiúsculas e acentos (`normalize("NFD")` sem as marcas, `toLocaleLowerCase("pt-BR")`). Telefones se comparam
pelos dígitos; o CEP, pelos 8 dígitos.
- Igual: **fica o que a pessoa digitou**, sem diálogo (a grafia dela costuma ser melhor que a da base).
- Vazio: preenche com o da consulta.
- Valor da consulta `null` ou vazio: não mexe no campo.
- Diferente: conflito.

Aplique a mesma comparação aos campos que já existem (`fullName`, `socialName`), para "Ana Souza" digitado não abrir
o diálogo contra "ANA SOUZA" da consulta. A data compara como hoje (`AAAA-MM-DD`).

### 3.2 Os campos novos

**Nome da mãe (`motherName`):**
- "Mãe não declarada" desmarcada: a regra de 3.1.
- "Mãe não declarada" marcada e `motherName` encontrado: é conflito. No diálogo: "Nome da mãe digitado: não declarada"
  e "Nome da mãe da consulta: {valor}". "Usar os dados da consulta" desmarca `motherUndeclared` e preenche
  `motherName`.

**Telefone e WhatsApp (`phones`):**
- O telefone encontrado é o item com `whatsapp: false`; o WhatsApp, o item com `whatsapp: true`. Compare cada um com o
  campo correspondente da tela pela regra de 3.1 (o da tela, como `displayPhones` mostra hoje).
- Monte a lista final com a mesma regra do `serializePhones` (telefone, depois WhatsApp; o mesmo número nos dois vira
  um só item com `whatsapp: true`) e grave com um único `form.setValue("phones", lista, { shouldDirty: true,
  shouldValidate: true })`. Se precisar, exporte de `contact-fields.tsx` uma função pura para isso; não duplique a
  regra.
- No diálogo: "Telefone digitado: {(82) 3333-0000}" / "Telefone da consulta: {…}" e "WhatsApp digitado: {…}" /
  "WhatsApp da consulta: {…}", com `C.formatPhone`.
- **Menor de idade não recebe telefone.** Decida pela data de nascimento que fica no formulário depois desta consulta
  (a da consulta ou a digitada que a pessoa manteve), com a mesma regra da tela (`C.isMinorOn` com o dia da unidade,
  como em `fields.tsx`). Menor: não preencha nem ponha telefones no diálogo.

**Endereço (`address`), um bloco:**
- Todos os campos do endereço da tela vazios: preencha os sete com o da consulta (`null` vira vazio).
- Algum campo já digitado: se **todos** os campos digitados forem iguais aos da consulta (3.1), preencha só os vazios,
  sem diálogo. Se algum for diferente, o endereço inteiro é **um** conflito no diálogo:
  - "Endereço digitado: {texto}" e "Endereço da consulta: {texto}", em uma linha cada, no formato
    `{logradouro}, {número}, {complemento} – {bairro}, {cidade}/{UF}, CEP {00000-000}`, pulando o que estiver vazio
    (com `C.formatCep`);
  - "Usar os dados da consulta" troca os sete campos (o que vier `null` fica vazio). Nunca misture partes.
- O CEP preenchido **não** dispara a consulta do CEP (já é assim com `setValue`; mantenha e teste).

### 3.3 O diálogo e as mensagens

- O diálogo continua um só, "Usar os dados da consulta?", com todas as linhas em conflito, na ordem dos campos na tela:
  nome civil, nome social, data de nascimento, nome da mãe, telefone, WhatsApp, endereço. Os dois botões trocam ou
  mantêm **tudo** o que está em conflito, como hoje. Os campos sem conflito já ficam preenchidos antes do diálogo.
- Ajuda da seção, logo abaixo do título: **"Digite o CPF e clique em Buscar dados do CPF. O nome, a data de
  nascimento, o nome da mãe, os telefones e o endereço vêm preenchidos, e você confere."**
- Mensagem de sucesso no `role="status"` (sem conflito, ou depois de "Usar os dados da consulta"), montada com o que
  de fato a consulta trouxe para os campos:
  - **"Preenchidos pela consulta: {lista}. Confira com a pessoa, principalmente o telefone e o endereço, que podem
    estar desatualizados."**, em que `{lista}` junta, nesta ordem e com "e" antes do último, os que vieram: "nome",
    "data de nascimento", "nome da mãe", "telefone", "WhatsApp", "endereço". Conta como "veio" o campo que a consulta
    trouxe, mesmo que já estivesse igual na tela. Exemplo: "Preenchidos pela consulta: nome, data de nascimento, nome
    da mãe, telefone, WhatsApp e endereço. Confira com a pessoa, principalmente o telefone e o endereço, que podem
    estar desatualizados."
  - Sem telefone e sem endereço na lista, a segunda frase vira **"Confira com o documento da pessoa."**
  - Com `birthDate: null`, acrescente no fim: **"A data de nascimento não veio: preencha à mão."**
  - Menor, com telefones na resposta: acrescente **"Os telefones do menor ficam com os responsáveis."** (e "telefone" e
    "WhatsApp" não entram na lista).
- "Manter o que digitei" continua: **"Você manteve o que digitou. Confira com o documento da pessoa."**
- Não encontrado, fora do ar, limite, consulta simulada, invalidação por mudança de CPF e resposta atrasada: como hoje.

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`,
  `src/features/addresses/**`, os contratos, `public/**` nem os E2E (`e2e/**`). São do Claude. Se faltar algo neles,
  escreva no relatório.
- Nada de CPF, nome, telefone ou endereço em `console`, storage ou URL. Tudo fica no estado do formulário.
- Não mude as regras para salvar nem crie validação nova.
- Nenhuma dependência nova.

## 5. Testes (Vitest + Testing Library)

Atualize `tests/patients/cpf-lookup.test.tsx`. Os objetos `answer` montados à mão precisam dos campos novos
(`motherName`, `phones`, `address`); hoje o `pnpm --filter @sl/web typecheck` falha justamente por isso nesse arquivo.
Mantenha os testes que já existem passando.

**No mínimo, novos:**
- formulário vazio: a consulta preenche nome da mãe, telefone, WhatsApp e os sete campos do endereço com os valores da
  API fictícia, e a mensagem de sucesso completa;
- CPF começando com `001`: só nome e data; mãe, telefones e endereço intactos; a mensagem sem "telefone" e "endereço"
  e com "Confira com o documento da pessoa.";
- nome digitado "heitor exemplo souza" (caixa e acento diferentes de propósito): **sem** diálogo e o nome digitado
  fica;
- nome da mãe digitado diferente: o diálogo mostra os dois; as duas escolhas funcionam;
- "Mãe não declarada" marcada: o diálogo mostra "não declarada"; "Usar os dados da consulta" desmarca e preenche;
  "Manter o que digitei" mantém marcada e o nome vazio;
- WhatsApp digitado diferente e telefone vazio: o telefone é preenchido na hora e só o WhatsApp vai para o diálogo;
  "Usar" troca e a lista `phones` final tem os dois números certos;
- endereço: todos vazios → preenche os sete; só o número digitado e igual → preenche os outros sem diálogo; CEP
  digitado diferente → uma linha de endereço no diálogo; "Manter" deixa o endereço digitado inteiro (nada da
  consulta); "Usar" troca os sete;
- o preenchimento do CEP não chama a consulta do CEP (espie a fachada de endereços que o teste já usa ou o `fetch`
  dela, sem mudar a fachada);
- menor (data da consulta ou digitada de menor de idade): telefones não preenchidos e a frase "Os telefones do menor
  ficam com os responsáveis.";
- o cadastro embutido na agenda (T-0080): a consulta preenche a mãe, os telefones e o endereço do mesmo jeito.

Se `tests/appointments/screens.test.tsx` ou `tests/patients/screens.test.tsx` quebrarem por causa da ajuda nova ou dos
campos preenchidos, ajuste só o necessário neles.

**Acessibilidade:** o diálogo com título e descrição; cada linha legível por leitor de tela; mensagens em
`role="status"`; o foco volta ao botão depois do diálogo; 375 px sem rolagem lateral (as linhas de endereço quebram).

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/patients/**" "apps/web/tests/patients/**" "apps/web/tests/appointments/**"
```

**Relatório:** `.ai/handoffs/T-0088-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
