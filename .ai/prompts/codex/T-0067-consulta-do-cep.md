# T-0067 — Consulta do CEP nos cadastros de endereço: o CEP primeiro, e a tela preenche o endereço

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0067.json`.
- A decisão é a `.ai/decisions/ADR-0039-consulta-do-cep.md` (item 6 é o das telas). Leia antes.
- O contrato é o 0.42.0 (`.ai/contracts/CHANGELOG.md`).

## O pedido

Pedido do proprietário (04/12/2026): "inicie com o cep onde ao digitar aparece o endereco do cep". Ele escolheu
**os dois** cadastros:
- **Paciente** (`features/patients/form.tsx`): CEP, logradouro, número, complemento, bairro, cidade e UF.
- **Unidade** (`features/admin/organization.tsx`, `UnitForm`, criar e editar): CEP, logradouro, número, complemento,
  bairro, cidade e UF (cidade e UF são obrigatórias na unidade).

A pessoa digita o CEP; a tela busca o endereço e preenche o logradouro, o bairro, a cidade e a UF; a pessoa completa
o número e o complemento. A API, os contratos, a fachada e a API fictícia já estão prontos.

## O que já existe

- **`createAddressesData(session).lookupCep(cep)`** (`@/features/addresses/data`; a sessão vem de `useSession()`;
  recrie com `useMemo` quando a sessão mudar). Devolve `C.CepAddress`:
  - `postalCode` (8 dígitos), `street`, `district`, `city`, `uf` (nulos quando o provedor não tem) e `source`;
  - o CEP geral de uma cidade traz só `city` e `uf` (logradouro e bairro nulos).
  - Erros (`ProblemError`; a mensagem pronta está no catálogo, use `problemMessage` como as outras telas):
    - `address.cep_not_found` (422);
    - `address.cep_lookup_unavailable` (503: fora do ar ou desligada no servidor);
    - `address.cep_lookup_limit_reached` (429, com `retryAfterSeconds`);
    - `access.forbidden` (sem `patients.write` nem `admin.units.manage` na unidade ativa);
    - `validation_failed` (CEP sem 8 dígitos; a fachada recusa antes da rede, então só chame com 8 dígitos).
- **A API fictícia** (`@/mocks/addresses/data`, já ligada em `src/test/setup.ts` para todos os testes de componente):
  - `00…` → não encontrado; `99…` → fora do ar; `98…` → limite (com `retryAfterSeconds: 1800`);
  - terminado em `000` → CEP geral (só "Maceió"/"AL");
  - qualquer outro → "Rua Simulada NNN" (os 3 últimos dígitos), "Bairro Simulado", "Maceió", "AL";
  - `addressesMockControls.delayMs` atrasa a resposta, para testar o "Buscando o endereço…" e a resposta atrasada.
- **Os campos de hoje:**
  - paciente: `TextField name="address.postalCode"` (com `format` do CEP), `address.street`, `address.number`,
    `address.complement`, `address.district`, `address.city`, `address.uf` (select), dentro do `FormProvider`;
  - unidade: `ContractForm` (`features/admin/components/shared.tsx`) com os campos `postalCode`, `street`, `number`,
    `complement`, `district`, `city`, `uf`. O `children` do `ContractForm` recebe o `form` (react-hook-form), como o
    `CopyEntityAddress` já usa.

## O que fazer

### 1. Um só comportamento, nos dois cadastros

Crie `features/addresses/cep-lookup.tsx` com o que os dois formulários usam (um hook e o componente da mensagem, por
exemplo). Os dois cadastros têm de se comportar igual.

### 2. Quando consultar

- **Quando o CEP fica com 8 dígitos pela digitação (ou colagem) da pessoa.** Não consulte ao abrir o cadastro que já
  tem CEP (editar paciente ou unidade): só quando a pessoa muda o CEP.
- O mesmo CEP já respondido não é consultado de novo. Depois de "fora do ar", sair do campo (blur) com os mesmos 8
  dígitos tenta de novo.
- **"Copiar o endereço do CNPJ"** (unidade) não dispara a consulta e não tem o endereço copiado sobrescrito.
- **Resposta atrasada:** se o CEP mudou enquanto buscava, a resposta antiga é ignorada (contador de geração, como o
  `importGeneration` do recebimento).

### 3. Como preencher

- Preencha `street`, `district`, `city` e `uf` com `setValue(..., { shouldDirty: true, shouldValidate: true })`.
- **Não apague o que a pessoa digitou.** Um campo recebe o valor do CEP se:
  - está vazio; ou
  - não foi mexido (`getFieldState(name).isDirty` falso: o valor que veio do cadastro salvo ou o padrão, como a UF
    inicial da unidade); ou
  - ainda tem o valor que a consulta anterior pôs (guarde o que foi preenchido).
  
  O campo que a pessoa digitou depois de abrir o formulário fica como está.
- **Valor nulo na resposta** (CEP geral): o campo que a consulta anterior preencheu é limpo; os outros ficam.
- **Número e complemento** nunca são tocados.
- **Foco:** com o endereço preenchido, o foco vai para o **Número**, só se ele ainda estiver no campo do CEP (não tire
  o foco de quem já foi para outro campo). No CEP geral, o foco vai para o **Logradouro**.

### 4. O que a tela diz

Logo abaixo do CEP, uma linha com `role="status"` e `aria-live="polite"`, ligada ao campo por `aria-describedby`:
- antes: "Digite o CEP para preencher o endereço." (texto de ajuda);
- enquanto busca: "Buscando o endereço…" (o campo do CEP continua editável; não trave o formulário);
- encontrado: "Endereço do CEP preenchido. Confira e informe o número.";
- CEP geral: "CEP geral de {cidade}/{UF}. Informe o logradouro e o bairro.";
- erro: a mensagem do catálogo (`problemMessage`), no estilo de aviso de sempre. Todos os campos continuam editáveis
  e o cadastro pode ser salvo com o endereço digitado à mão.

Nada vai para console, storage ou URL (o CEP do paciente é parte do endereço dele).

### 5. O CEP primeiro

O CEP já é o primeiro campo do endereço nos dois cadastros. Mantenha assim. No paciente, o bloco "Endereço
(opcional)" continua opcional; na unidade, o rótulo "CEP (opcional)" continua.

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, os contratos nem os E2E
  (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não consulte o CEP fora dos dois cadastros.
- Nenhuma dependência nova.

## Testes (Vitest + Testing Library, com os mocks de sempre)

**`apps/web/tests/addresses/cep-lookup.test.tsx`** (o comportamento compartilhado):
- digitar "57035-123" preenche "Rua Simulada 123", "Bairro Simulado", "Maceió", "AL", mostra a mensagem de
  encontrado e põe o foco no Número;
- o logradouro digitado pela pessoa antes do CEP continua; o que a consulta anterior preencheu é trocado por outro
  CEP (ex.: 57035-123 e depois 57035-456);
- CEP geral (57000-000): cidade e UF, logradouro e bairro limpos se vieram da consulta anterior, a mensagem do CEP
  geral e o foco no Logradouro;
- 00…, 99… e 98…: a mensagem do catálogo de cada um, sem mudar os campos;
- com `addressesMockControls.delayMs`, "Buscando o endereço…" aparece; trocar o CEP durante a busca ignora a resposta
  antiga (zere o `delayMs` no `afterEach`).

**`apps/web/tests/patients/screens.test.tsx`:** no cadastro novo, o CEP preenche o endereço e o cadastro salva com
ele; ao editar um paciente que já tem CEP, nada é consultado ao abrir (o logradouro salvo continua e não aparece
"Buscando…").

**`apps/web/tests/admin/organization.test.tsx`:** na nova unidade, o CEP preenche logradouro, bairro, cidade e a UF
(troca a UF padrão, que não foi mexida); "Copiar o endereço do CNPJ" não dispara a consulta.

**Acessibilidade:** a mensagem tem `role="status"` e está ligada ao campo do CEP; a 375 px nada corta nem rola na
lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0067-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
