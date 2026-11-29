# T-0050 — Download do XML e do DANFSe da NFS-e

## 1. Entrega

No detalhe da nota, adicionados **Baixar XML** e **Baixar DANFSe (PDF)** para notas do emissor nacional (`homologation` ou `production`), autorizadas ou canceladas, com `fiscal.read` na unidade da nota. A Produção Restrita mostra “Documento de teste, sem valor fiscal.” junto às ações e associa o aviso aos botões por `aria-describedby`.

Cada ação chama `downloadXml(id)` ou `downloadDanfse(id)` da fachada existente e entrega o mesmo objeto retornado a `saveFiscalFile`, preservando nome e Blob da API. Uma trava compartilhada bloqueia concorrência entre os dois formatos; ambos ficam desabilitados durante a espera e o acionado mostra “Baixando…” com `aria-busy`. Respostas após desmontagem da tela, inclusive perda de acesso, não iniciam salvamento.

As duas recusas previstas usam os textos solicitados e preservam `detail` em `role="alert"` junto aos botões. Demais erros usam o catálogo. Nova tentativa limpa a mensagem anterior. Não há abertura de aba, renderização do arquivo nem implementação de auditoria no cliente.

O mock substitui os stubs por arquivos fictícios com MIME e nomes solicitados. Reutiliza a verificação de leitura/unidade de `document(id)` antes de verificar elegibilidade. O processamento da fila respeita o ambiente nacional habilitado no CNPJ e mantém `simulated` quando desligado/ausente.

Falhas podem ser controladas por nota e formato:

```ts
getFiscalStore(session).downloadRejections[noteId] = {
  danfse: {
    code: "fiscal.document_without_xml", // ou fiscal.provider_unavailable
    detail: "O ADN ainda não tem esta nota.",
  },
};
// Também aceita a chave xml. Remova a entrada para permitir nova tentativa.
```

## 2. Arquivos criados/alterados

- `apps/web/src/features/fiscal/detail.tsx`: integração das ações no detalhe.
- `apps/web/src/features/fiscal/downloads.tsx`: componente de download, elegibilidade, espera e erros.
- `apps/web/src/mocks/fiscal/data.ts`: arquivos fictícios, controle de falhas e ambiente da fila.
- `apps/web/tests/fiscal/fixtures.ts`: preparação de nota nacional pela configuração e fila do mock.
- `apps/web/tests/fiscal/downloads.test.tsx`: 21 testes de componente, com fachada substituída e `saveFiscalFile` espiado.
- `apps/web/tests/fiscal/download-mock.test.ts`: 11 testes do mock.
- `.ai/handoffs/T-0050-codex.md`: este relatório.

## 3. Componentes

| Componente | Caminho | Estados | Testes |
| --- | --- | --- | --- |
| FiscalDownloads | `apps/web/src/features/fiscal/downloads.tsx` | Elegível, oculto, baixando XML/PDF, erro e nova tentativa; produção e homologação | `downloads.test.tsx` |
| FiscalDetailPage | `apps/web/src/features/fiscal/detail.tsx` | Integração com acesso à nota | Suíte fiscal existente e novos testes de download |

## 4. Design e acessibilidade

- Botões `outline` existentes, em região nomeada “Arquivos da nota”.
- Layout com `flex-wrap`, `min-w-0` e quebra de textos longos, sem largura fixa, preparado para 768 px.
- Ativação por teclado coberta nos dois formatos, descrição acessível do aviso e erros em região de alerta.
- Indicador de espera usa `loading` do botão compartilhado; animação desativada quando há preferência por movimento reduzido.
- Nenhuma dependência ou alteração em primitivos, shell, autenticação, fachada ou contratos.

## 5. Validação final

Todos os quatro comandos foram executados na versão final e terminaram com código **0**.

### `pnpm --filter @sl/web lint`

```text
$ eslint .
```

Sem erros ou avisos.

### `pnpm --filter @sl/web typecheck`

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 Test Files  130 passed (130)
      Tests  2480 passed (2480)
   Start at  16:01:10
   Duration  26.29s (tests 51%, import 20%, environment 19%, setup 6%, transform 4%)

    Isolate  130 workers spawned · ~557ms startup each (spawn + environment, per file)
             at least ~5.01s faster with isolate: false — reuses workers across files instead of one per file
```

Avisos informativos do runner/configuração existente; não houve mudança de configuração. Os 32 testes novos também passaram em execução direcionada. Durante o desenvolvimento foram corrigidos o mock de navegação necessário ao SessionProvider e o uso de `loading` para que o botão compartilhado exponha `aria-busy`; a suíte completa acima já inclui as correções.

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`

```text
Checking formatting...
All matched files use Prettier code style!
```

Também executado `git diff --check`, sem apontamentos. Branch conferida: `feature/codex-T-0050-download-xml-danfse`.

## 6. Capturas de tela

Não foram produzidas capturas nem feita inspeção visual em navegador a 768 px. A responsividade foi revisada no código; os testes de componente usam jsdom, que não valida geometria de layout.

## 7. Escopo

Nenhum desvio. Alterações restritas aos caminhos da T-0050 e ao relatório. Sem rede, novas dependências, commits ou alterações de branch. A fachada `features/fiscal/data.ts` foi somente importada.

## 8. Limitações e pendências

- E2E não criados nem executados: a tarefa atribui os E2E ao Claude. A verificação visual a 768 px fica para essa revisão.
- O PDF do mock contém somente bytes fictícios com assinatura `%PDF-`, conforme solicitado; não representa um DANFSe renderizável real.
- Integração com emissor/ADN e auditoria real não foram exercitadas; os testes usam a fachada substituída e dados fictícios.

## 9. Solicitações ao Claude

Nenhuma solicitação de dependência, endpoint, contrato ou configuração. Revisar a entrega e realizar os E2E previstos para o Claude.

## 10. Riscos percebidos

Nenhum novo risco identificado na revisão. A elegibilidade na tela é UX; a autorização efetiva permanece na API. Nenhum conteúdo do arquivo é mostrado ou registrado em console. Mensagens `detail` são texto React, sem HTML interpretado. A avaliação visual/geométrica e o fluxo real de salvamento no navegador dependem dos E2E citados acima.
