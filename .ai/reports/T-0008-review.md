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
