# T-0034 — "Alterar" e "Excluir", parte 1: o componente único e as telas da API nova (C-23)

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar.

**Regras**
- Trabalhe só nos caminhos `allowed` de `.ai/scope/T-0034.json`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- LGPD: nada de CPF, nome ou dado de saúde em URL, `localStorage` ou `console`.
- As fachadas (`features/*/data.ts`) e os contratos (`@sl/contracts`) são do Claude: use-os, não os altere.

## Contexto

O proprietário pediu "Alterar" e "Excluir" em todos os módulos (decisão 34, 27/11/2026). O "Excluir" faz o que o tipo de registro permite:
- o cadastro é **inativado** e pode ser reativado;
- o lançamento é **estornado ou cancelado**, com motivo;
- só o **rascunho** sem efeito é **apagado**.

Nada do livro-razão some. O desenho está em `.ai/architecture/M06-revisao-financeiro.md`, seções 5.1 e 5.2. Leia as duas.

Esta é a **parte 1**, com quatro entregas:
1. o componente único do design system;
2. as três telas cuja API acabou de sair (C-23, contratos **0.23.0**, `.ai/contracts/CHANGELOG.md`);
3. a regra das três operações nos mocks;
4. os testes.

As outras telas do mapa vêm nas partes seguintes, usando o componente desta.

## 1. O componente único (`components/ds`)

Use as peças de `components/ui` (`dropdown-menu`, `dialog`, `radio-group`, `textarea`, `button`), sem editá-las. Crie dois arquivos com testes ao lado (`*.test.tsx`).

### `components/ds/record-actions.tsx`

Menu de ações da linha e botões do cabeçalho do detalhe.

- **Na lista:** um botão por linha, de nome acessível **"Ações: <rótulo da linha>"**, abre um menu com os itens (`menuitem`).
  - Normalmente os itens são **"Alterar"** e **"Excluir"**.
  - O teclado funciona: setas, Enter, Esc, e o foco volta ao botão.
- **No detalhe:** os mesmos itens como botões no cabeçalho.
- **Item que não se aplica pela situação ou pela permissão:** continua visível, mas desabilitado (`aria-disabled`), com o **motivo em texto** ligado por `aria-describedby`.
  - O motivo não pode ficar só num tooltip nem só na cor.
  - Exemplo: "Preço em vigor: para trocá-lo, cadastre um preço novo."
- **Item que não existe naquela tela** (no mapa, "—"): não é passado ao componente.
- **API sugerida:** `items: { key, label, onSelect, disabledReason?: string | null, tone?: "danger" }[]`. A forma final é sua.

### `components/ds/delete-dialog.tsx`

A confirmação do "Excluir". Ela diz o efeito real no título e no texto.

- **Efeitos:** `effect: "deactivate" | "reverse" | "cancel" | "delete"`.
- **Textos-base, de 5.1** (o nome do registro vem por propriedade):
  - **Inativar:** "Excluir este fornecedor? Ele sai das listas e continua no histórico. Você pode reativá-lo depois."
  - **Estornar ou cancelar:** "Excluir esta despesa? Será lançado um estorno com o motivo, e outra pessoa precisa aprovar." Use a variação certa de cada tela.
  - **Apagar:** "Excluir este rascunho? Esta ação não pode ser desfeita."
- **Motivo, quando a operação pede:**
  - texto livre: campo **"Motivo"**, com 3 a 300 caracteres e contador;
  - lista fechada: grupo de opções **"Motivo da anulação"**, sem texto livre.
- **Botão final:** **"Confirmar exclusão"**, com estado de envio e sem clique duplo.
- **Erro da API:** aparece dentro do diálogo, com `role="alert"`, pelo mesmo tratamento de problemas das outras telas. O diálogo não fecha.
- O foco fica preso no diálogo e volta ao gatilho ao fechar.

## 2. As três telas

### Financeiro › Transferências (`features/finance/transfers.tsx`, rota `/financeiro/transferencias`)

Fachada: `finance.reverseTransfer(id, { reason })`.

- **Menu da linha:** só **"Excluir"**. O mapa não tem "Alterar" para transferências.
- **Efeito:** `reverse`.
  - Título: "Excluir esta transferência?"
  - Texto: "Será lançado um estorno com o motivo, e os valores voltam às contas de origem. A transferência fica no histórico como estornada."
  - Motivo em texto livre, obrigatório.
- **Quando está habilitado:**
  - transferência `done`;
  - depósito `in_transit` ou `done`.
- **Desabilitado, com o motivo:**
  - já estornada: "Transferência já estornada.";
  - quem registrou ou confirmou (`recorded.userId` ou `received.userId` igual ao usuário da sessão): "Quem registrou ou confirmou não estorna: peça a outra pessoa.";
  - sem `finance.approve`: "Sem permissão para estornar transferências."
- **Erros da API:**
  - `finance.self_approval`;
  - `finance.insufficient_balance`, com a mensagem "O estorno deixaria a conta de destino sem saldo (o cofre não fica negativo).";
  - `finance.invalid_transition`.
  - Depois do erro, recarregue a lista.
- **Situação `reversed`:**
  - selo **"Estornada"**, com texto e não só cor;
  - "Estornada por <nome> em <data e hora>", e o motivo (`reversed`);
  - o filtro de situação ganha "Estornadas".
- Mantenha tudo o que a tela já faz: lista, nova transferência, depósito e confirmação.

### Vendas › Preços (`features/sales/prices.tsx`, rota `/vendas/precos`)

Fachada: `sales.cancelPrice(id)`. A permissão `sales.prices.manage` é de rede.

- **No histórico de preços de um item, cada entrada tem o menu com:**
  - **"Alterar"**: abre o formulário de preço novo já com o item e a unidade, e explica que "Alterar cria um preço novo, com a vigência que você escolher; o atual continua no histórico." A tabela é só de inclusão.
  - **"Excluir"**: efeito `cancel`.
    - Título: "Excluir este preço agendado?"
    - Texto: "Ele não entra em vigor e fica no histórico como cancelado."
    - Sem motivo.
- **"Excluir" habilitado** só para o preço **agendado** (`validFrom` no futuro e `cancelled` nulo).
- **"Excluir" desabilitado, com o motivo:**
  - preço em vigor: "Preço em vigor: para trocá-lo, cadastre um preço novo.";
  - já cancelado: "Preço já cancelado.";
  - sem a permissão: "Só a gestão da rede altera a tabela de preços."
- **Erro `sale.price_in_effect`:** a vigência chegou enquanto a tela estava aberta. Mostre a mensagem e recarregue.
- **Preço cancelado:** selo **"Cancelado"** e "Cancelado por <nome> em <data>" (`cancelled`). Fica fora do preço vigente.

### CRM › Histórico de contatos (`features/crm/history.tsx`, rota `/crm/historico`)

Fachada: `crm.voidContact(id, { reason })`.

- **Menu de cada registro:** só **"Excluir"** (anular). O registro não tem texto livre, então não há "Alterar".
- **Efeito:** `cancel`.
  - Título: "Excluir este registro de contato?"
  - Texto: "O registro fica no histórico, marcado como anulado, e a pessoa volta à lista se ainda tiver doses a oferecer."
  - No contato com `outcome: "opted_out"`, mais esta frase: "A autorização retirada não volta: só o titular autoriza de novo."
- **Motivo:** obrigatório, da lista fechada `CRM_CONTACT_VOID_REASONS`, com os rótulos de `CRM_CONTACT_VOID_REASON_LABELS`. Use o grupo de opções "Motivo da anulação".
- **Quando está habilitado:**
  - para o autor (`created.userId` = usuário da sessão) até `CRM_CONTACT_VOID_WINDOW_HOURS` (24 h) depois de `created.at`;
  - para quem tem `crm.void` na unidade.
- **Desabilitado, com o motivo:**
  - sem `crm.contact`: "Sem permissão para registrar contatos.";
  - fora do prazo ou registro de outra pessoa, sem `crm.void`: "Passadas 24 horas, ou num registro de outra pessoa, só o Gerente anula.";
  - já anulado: "Registro já anulado."
- **Erro `crm.void_not_allowed`:** mostre a mensagem e recarregue.
- **Registro anulado:** selo **"Anulado"**, o motivo pelo rótulo e "Anulado por <nome> em <data>" (`voided`).

### Auditoria

Em `features/admin/audit-changes.ts`, dê rótulos e campos legíveis às ações novas, como nas outras:
- `finance.transfer_reversed`: `kind`, `previousStatus`, `amount`, `reason`;
- `sale_price.cancelled`: `itemKind`, `itemId`, `unitId`, `price`, `validFrom`;
- `crm.contact_voided`: `contactId`, `list`, `outcome`, `reason`, `byAuthor`.

## 3. A regra nos mocks (espelho da API)

Hoje as três operações só recusam (`resource.not_found`); quem pôs essas recusas foi o Claude. Troque-as pela regra.

- **`mocks/commerce/settlements.ts` › `reverseTransfer`**
  - **Permissão:** pede `finance.approve`. As contas da unidade precisam da permissão nessa unidade; a bancária sem unidade, da permissão de rede. Faltando, `resource.not_found`.
  - **Situação:** só a transferência `done` ou o depósito `in_transit`/`done`. Fora disso, `finance.invalid_transition`.
  - **Quem estorna:** quem registrou ou confirmou recebe `finance.self_approval`.
  - **Lançamentos:** estorne no razão do mock do último ao primeiro, na ordem da API.
    1. A entrada no destino.
    2. A saída do trânsito.
    3. A diferença da chegada.
    4. A entrada no trânsito.
    5. A saída da origem.
  - **Saldo:** cofre, caixa e trânsito não ficam negativos (`finance.insufficient_balance`).
  - **Registro:** marque `status: "reversed"` e `reversed` (carimbo e motivo). O extrato mostra os estornos.
- **`mocks/commerce/sales.ts` › `cancelPrice`**
  - **Permissão:** pede `sales.prices.manage`, de rede.
  - **Já cancelado:** devolve o mesmo preço.
  - **Em vigor** (`validFrom <= agora`): `sale.price_in_effect`.
  - **Agendado:** marca `cancelled`.
  - **Vigência:** o preço cancelado fica fora de `currentPrices` e não conta na checagem de "já há um preço com esta vigência" do `createPrice`.
- **`mocks/crm/data.ts` › `voidContact`**
  - **Permissão:** pede `crm.contact` na unidade do registro; sem ela, `resource.not_found`.
  - **Já anulado:** devolve o mesmo registro.
  - **Quem anula:** o autor até 24 h; depois, ou de outra pessoa, só com `crm.void` na unidade. Fora disso, `crm.void_not_allowed`.
  - **Registro:** marca `voided` (carimbo e motivo).
  - **Lista:** o anulado não conta no "último contato" nem nos 30 dias fora da lista.
  - **Autorização:** a revogação gravada junto não volta.

Atualize os READMEs dos mocks com o que mudou.

## 4. Testes (Vitest)

- **Componentes:**
  - o menu abre e fecha pelo teclado e devolve o foco;
  - o item desabilitado tem o motivo ligado por `aria-describedby`;
  - o diálogo mostra o texto de cada efeito, pede o motivo quando deve, não envia duas vezes e mostra o erro sem fechar.
- **Telas:**
  - **Transferências:** estorno habilitado e desabilitado em cada caso, o erro de saldo e o selo.
  - **Preços:** o agendado cancela, o em vigor fica desabilitado, e "Alterar" abre o formulário.
  - **CRM:** o autor no prazo anula, o motivo vem da lista fechada, há a frase do `opted_out`, e fora do prazo o item fica desabilitado.
  - Espione as fachadas.
- **Mocks:** as regras da seção 3, inclusive a ordem dos estornos com o saldo do trânsito.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

O E2E é do Claude: não rode nem edite `e2e/**`. Ele vai usar estes rótulos, então mantenha-os exatos:
- "Ações: …";
- "Alterar", "Excluir";
- "Confirmar exclusão", "Motivo", "Motivo da anulação";
- "Estornada", "Cancelado", "Anulado";
- os títulos dos diálogos acima.

Os rótulos que os E2E atuais usam nessas telas (Transferências, Preços, Histórico do CRM) também não mudam.

**Relatório:** escreva `.ai/handoffs/T-0034-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
