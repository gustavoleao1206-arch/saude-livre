# T-0050 — Download do XML e do DANFSe da NFS-e

## 0. Leitura obrigatória antes de começar

- `AGENTS.md` e `apps/web/AGENTS.md`.
- As telas fiscais: `apps/web/src/features/fiscal/*.tsx` (em especial `detail.tsx` e `shared.tsx`), o mock `apps/web/src/mocks/fiscal/data.ts` e os testes `apps/web/tests/fiscal/**`.
- A fachada `apps/web/src/features/fiscal/data.ts` (do Claude: importe, não edite) e, como exemplo de botão de download, a exportação em CSV dos relatórios (`features/reports`, que usa `saveReportCsv`).
- Os problemas `fiscal.*` em `packages/contracts/src/problems.ts` (somente leitura).

## 1. Identificação

- **Tarefa:** T-0050. **Branch:** `feature/codex-T-0050-download-xml-danfse`. **Worktree:** `../codex-T-0050`.
- **Base:** `feature/claude-nfse-b` (o develop com o emissor nacional, mais o XML cifrado e o DANFSe da API).
- **Escopo:** `.ai/scope/T-0050.json`. **Revisor:** Claude.
- Sem commits, sem rede e sem dependências novas. Textos em português claro.

## 2. Objetivo

A API agora guarda cifrado o XML autorizado da NFS-e do emissor nacional e busca o DANFSe (o PDF da nota) no Ambiente de Dados Nacional na hora (ADR-0020 §5). Falta a tela: dois botões no detalhe da nota, **Baixar XML** e **Baixar DANFSe (PDF)**.

## 3. Regras

- **Quem vê os botões:** só quem tem `fiscal.read` na unidade da nota (a mesma regra que já deixa ver o detalhe).
- **Em quais notas:** só nas notas do emissor nacional (`environment` igual a `homologation` ou `production`) com situação `authorized` ou `cancelled`. Na nota simulada, na fila, emitindo ou rejeitada, os botões não aparecem.
- **Na Produção Restrita** (`homologation`), um aviso curto junto aos botões: "Documento de teste, sem valor fiscal."
- **Ao clicar:**
  - chame `downloadXml(id)` ou `downloadDanfse(id)` da fachada e salve com `saveFiscalFile(file)` (o nome do arquivo vem da API);
  - o botão fica ocupado ("Baixando…") e desabilitado enquanto espera; um clique por vez;
  - não abra o arquivo numa aba nova nem mostre o conteúdo na tela.
- **Erros** (com mensagem clara, junto aos botões, em uma região `role="status"`/`alert` acessível):
  - `fiscal.document_without_xml`: "Esta nota ainda não tem o arquivo no emissor nacional. Tente de novo mais tarde." Mostre também o `detail`, se vier (ex.: "O ADN ainda não tem esta nota.");
  - `fiscal.provider_unavailable`: "O emissor nacional está fora do ar agora. Tente de novo em alguns minutos." e o `detail`, se vier (ex.: certificado ausente);
  - os demais: a mensagem do catálogo, como as telas fiscais já fazem.
- O download fica registrado na auditoria pela API: não é preciso nada na tela.

## 4. Mock (`mocks/fiscal/data.ts`)

O Claude deixou stubs provisórios de `downloadXml` e `downloadDanfse`; troque pela implementação:
- `fiscal.read` na unidade da nota, como o `document(id)`;
- só a nota do emissor nacional autorizada ou cancelada; as demais → `fiscal.document_without_xml`;
- o XML como `Blob` de `application/xml` com um conteúdo fictício e o nome `NFSe-<número>.xml`; o DANFSe como `Blob` de `application/pdf` começando com `%PDF-` e o nome `DANFSe-<número>.pdf`;
- uma forma de teste de simular a falha (`fiscal.provider_unavailable` com `detail`, e `fiscal.document_without_xml` com `detail`), como o `cancelRejections` da T-0048;
- a nota autorizada pelo "processamento da fila" do mock pode ganhar um `environment` do emissor nacional quando o CNPJ estiver com o emissor nacional ligado (`national.environment` diferente de `disabled`), para os testes.

## 5. Arquivos PERMITIDOS

`apps/web/src/features/fiscal/**` (menos `data.ts`), `apps/web/src/mocks/fiscal/**`, `apps/web/tests/fiscal/**` e o relatório `.ai/handoffs/T-0050-codex.md`.

## 6. PROIBIDO

`apps/web/src/features/*/data.ts`, `apps/web/src/lib/**`, `apps/web/src/app/**`, `apps/web/src/test/**`, `apps/web/src/components/ui/**`, `apps/web/e2e/**`, `packages/**`, dependências novas, rede e commits.

## 7. Testes obrigatórios

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

Testes de componente (com `vi.mock("@/features/fiscal/data", …)`, mantendo o `saveFiscalFile` substituído por um espião):
- os dois botões na nota autorizada e na cancelada do emissor nacional, com o aviso na Produção Restrita;
- nenhum botão na simulada, na rejeitada e na que está na fila;
- o clique chama a fachada e salva com o nome da API; o botão fica ocupado enquanto espera;
- as mensagens de `fiscal.document_without_xml` e de `fiscal.provider_unavailable`, com o `detail`;
- nada do download sem `fiscal.read`.

Os E2E são do Claude: não crie E2E.

## 8. Relatório (`.ai/handoffs/T-0050-codex.md`)

O que foi feito, os arquivos alterados, a saída dos quatro comandos e o que ficou de fora ou em dúvida.

## Critérios de aceite

- Quem tem `fiscal.read` baixa o XML e o DANFSe das notas autorizadas ou canceladas do emissor nacional, com o nome do arquivo da API.
- As recusas aparecem como mensagens claras; nenhum conteúdo do arquivo na tela.
- Acessível, utilizável em 768 px, em português; lint, tipos, testes e prettier verdes; nenhum arquivo fora do escopo.
