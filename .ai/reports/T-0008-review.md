# Revisão da T-0008 (Claude) — rodada 1

**Parecer: correções necessárias (rodada 2, `.ai/prompts/codex/T-0008-r2.md`).**

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`, commit provisório `e385ec8`) | ✅ 29 arquivos, todos no escopo; fachadas intactas |
| Lint, tipos, prettier | ✅ |
| Vitest | ⚠️ 718 passaram, 3 falharam (fora do escopo do Codex: `session-gate.test.ts` e dois do `app-shell.test.tsx`) |
| E2E com mocks e axe (rodado pelo Claude fora do sandbox, porta 3208) | ❌ 139 passaram, 8 falharam |

### Falhas dos E2E
1. **Menu (design system e testes do shell):** o item "Estoque de vacinas" mudou para `soon`.
   - Era `available`, com a página "Módulo em construção".
   - O erro foi do prompt da rodada 1: volta para `available`.
2. **Rótulos ambíguos nos E2E:** `getByLabel('Razão social')` e `getByLabel('Sigla')` também casam com os campos de busca ("Buscar razão social, nome…", "Buscar por nome ou sigla").
3. **Contraste (`color-contrast`):** no diálogo "Aprovar" (`#radix-…`) e no "Editar rascunho" a 375 px (`.bg-primary`).
   - Rodando o axe nas mesmas telas depois que as animações terminam, **não há violação**: o axe mediu no meio de transições.

## Revisão independente (só leitura)

Achados incorporados à rodada 2, com as decisões do Claude:
- **ALTA:**
  - o mock aprovava pedido de fornecedor com licença vencida;
  - o aviso de pedido fracionado tinha outra regra, e o teste confirmava a regra errada.
- **MÉDIA:**
  - busca numérica do mock devolvia tudo;
  - rejeição exigia alçada (a API não exige);
  - revalidação do fornecedor em qualquer edição;
  - formatador de dinheiro com negativos;
  - data em UTC;
  - foco perdido depois dos diálogos;
  - lacunas de teste.
- **BAIXA:** itens 12 a 18 (ver o prompt).

## Corrigido pelo Claude na API e nos contratos (0.4.2, `cdfd681`)
- **Chave do nome da vacina:** `normalizePersonName` descartava os dígitos (HPV4 = HPV9; busca por "13" achava tudo; "1." dava erro 500). Agora usa `normalizeCatalogName`, que mantém os dígitos.
- **Lista de fornecedores** (`SupplierListItem`): sem o contato comercial (LGPD, minimização). Só o detalhe o traz.

## Fica com o Claude na integração (fora do escopo do Codex)
- `src/lib/security/session-gate.ts`: rotas `catalogo`, `compras` e `fornecedores`.
- `e2e/support/fake-api.ts`: perfil `financeiro`.

# Rodada 2

**Parecer: quase aprovada; rodada 3 curta (`.ai/prompts/codex/T-0008-r3.md`).**

- Escopo ✅ (30 arquivos); lint, tipos e prettier ✅.
- Vitest: 803 passaram; a única falha é a do `session-gate.test.ts`, que fica com o Claude.
- E2E (Claude, fora do sandbox): ✅ **147 passaram**, inclusive o axe das oito telas nos temas claro e escuro, em 375, 768 e 1440 px.
- Revisão independente: 15 dos 16 itens resolvidos; 3.3 (foco) parcial. Regressões MÉDIA:
  - o total do pedido acima de 12 dígitos derruba o formulário;
  - depois de um erro, a lista mostra dados de outra consulta.
- **Decisões do Claude:**
  - selo da licença pela lista filtrada por CNPJ (sem buscar o contato);
  - a busca do mock segue a da API (`ilike`, com acento), salvo o nome da vacina.
- **API corrigida pelo Claude** (`c416893`): na rejeição, o criador não entra na lista de autores.

# Rodada 3

**Parecer: APROVADA e integrada (`671d744`).**

- **Itens obrigatórios,** conferidos pelo Claude no código:
  - o total do pedido acima do limite mostra "—" com a mensagem e bloqueia o envio;
  - consulta nova começa vazia;
  - erro sem dados de outra consulta;
  - compras não chamam `suppliers.get`;
  - o mock recusa a criação sem escrita na unidade ativa.
- **Verificação:** escopo ✅ (31 arquivos); lint, tipos e prettier ✅; Vitest com 815 testes ✅ e a falha do `session-gate` corrigida pelo Claude na integração.
- **E2E (Claude):** 146 de 147 na primeira execução. A falha era o axe medindo o botão de enviar do pedido no meio da transição de desabilitado para habilitado, quando o catálogo termina de carregar (contraste 2,94 por ~150 ms; rodando direto na tela, 36 vezes, nenhuma violação).
- **Ajuste do Claude na aprovação** (`e2e/supplies.spec.ts`): o axe se repete até passar (`toPass`), depois de dois quadros e sem animação rodando ou pendente. Uma violação que persiste continua falhando. Resultado: **56 de 56** em 4 repetições do arquivo.
- **Integração (Claude):**
  - `session-gate.ts` com `catalogo`, `compras` e `fornecedores`;
  - perfil `financeiro` na API fictícia dos E2E.
- **Fica para a C-11:**
  - trocar as fachadas pela API real;
  - API fictícia dos E2E para catálogo, fornecedores e compras;
  - E2E de ponta a ponta.
