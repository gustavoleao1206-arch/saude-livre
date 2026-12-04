# T-0066 — Leitura da DANFE no recebimento

## O que mudou

- `receipt-document.tsx`: campos de arquivo com rótulos visíveis para XML e **Ler a nota (foto ou PDF)**, lado a lado a partir de `sm` e empilhados no celular. O novo campo usa `RECEIPT_DOCUMENT_ACCEPT`, sem `capture`.
- Validação local antes da chamada à fachada; erro junto do campo com `role="alert"`, `aria-describedby`, `aria-invalid` e foco. Erros da API usam `problemMessage`, incluindo o `detail` de `document.file_invalid`.
- Durante a leitura da DANFE, campo desabilitado com **Lendo a nota…**, `aria-busy` e aviso de que pode levar até dois minutos.
- XML e DANFE compartilham uma geração de importação: resultados, erros e finalizações antigos não alteram a leitura mais recente. A desmontagem invalida a leitura pendente.
- Consulta informativa de `receiptDocumentStatus()` uma vez por montagem, inclusive sob StrictMode. IA desligada muda a ajuda; falha do status não impede a tela nem a leitura.
- `receipt-form.tsx`: preenchimento compartilhado de nota, itens e duplicatas, mantendo a limpeza do fornecedor quando muda o emitente e a busca existente por `receiptOptions`. Mensagens diferentes com/sem itens, avisos da fachada e avisos de unidade comercial via `Notice`.
- `draftFields` aceita sugestões opcionais por `itemNumber`, prioriza GTIN e só usa produtos presentes no catálogo carregado. O produto selecionado determina o fator das doses dos lotes.
- Campos obrigatórios não lidos continuam vazios. O recebimento só é lançado pela confirmação da pessoa.
- `receipt-document.test.tsx`: 20 casos cobrindo preenchimento/recebimento, sugestões e prioridade do GTIN, marcadores sem IA/não nota, arquivos inválidos, acessibilidade, espera, concorrência entre leituras/XML, erros, status, campos ausentes e avisos.
- Os quatro testes existentes permitidos receberam apenas mock parcial da fachada: preservam os auxiliares reais e delegam `createStockData` ao mock existente, sem importação dinâmica circular na fábrica do mock.

## Decisões

- Extração dos dois seletores para o arquivo opcional previsto no escopo; a aplicação dos dados permanece no formulário, para manter o comportamento de parcelas e fornecedor do XML.
- Inputs nativos preservam teclado e escolha de câmera/galeria. `min-w-0`, largura integral e uma coluna no celular evitam que os novos seletores imponham largura mínima ao formulário. A revisão visual real em 375 px ainda depende do ambiente do Claude.
- Erros de leitura ficam no componente de importação e não alteram os dados já preenchidos; a validação contratual do recebimento permanece a existente.
- Sem mudanças de fachada, mocks compartilhados, contratos, dependências, E2E ou arquivos de segurança. Sem commits ou acesso a serviços externos. Nenhum conteúdo documental foi acrescentado a console, storage ou URL.

## Verificações

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem avisos na execução final. |
| `pnpm --filter @sl/web typecheck` | Aprovado. |
| `pnpm --filter @sl/web test` | Executado, mas ficou parado após `RUN`, sem concluir nem reportar testes; interrompido. Não aprovado. Ver diagnóstico abaixo. |
| `pnpm --filter @sl/web exec vitest run tests/stock/receipt-document.test.tsx tests/stock/receipt-installments.test.tsx tests/stock/screens.test.tsx tests/stock/final-review-screens.test.tsx tests/stock/owner-decisions-screens.test.tsx --maxWorkers=2` | Aprovado: **5 arquivos, 101 testes**, incluindo os 20 novos casos. |
| `pnpm --filter @sl/web exec vitest run tests/stock/transfer-alerts.test.tsx --maxWorkers=1` | Diagnóstico com limite externo de 30 s: também ficou em `RUN` sem resultados. Arquivo existente não alterado, sem importar o formulário novo. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox: `listen EPERM: operation not permitted 0.0.0.0:3200`; nenhum E2E executado. |
| `git diff --check` | Aprovado. |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0066` | Aprovado: 8 arquivos dentro do escopo da tarefa, incluindo arquivos novos e este relatório. |

As primeiras tentativas locais detectaram um campo obrigatório ausente na fixture de status e uma fixture de validação com temperatura ainda vazia; ambas foram corrigidas antes dos resultados aprovados acima. As primeiras execuções focadas também ficaram presas com uma fábrica de mock que aguardava a importação do próprio mock; foram interrompidas e substituídas pela delegação síncrona descrita acima.

## Solicitações ao Claude

1. **Setup compartilhado do Vitest:** revisar `apps/web/src/test/setup.ts`. Sua fábrica de mock de `@/features/stock/data` aguarda `import("@/mocks/supplies/stock")`; esse módulo agora importa `receiptDocumentFileProblem` da própria fachada. O ciclo explica a paralisação observada nas execuções sem a substituição local. Além disso, o mock global exporta somente `createStockData`, omitindo os auxiliares novos. Os cinco testes permitidos usam mock parcial com os exports reais e uma função que delega ao `createStockMock` já importado, e passam. Aplicar o ajuste compartilhado sob responsabilidade do Claude e repetir a suíte completa. Não alterei o setup, pois está fora do escopo.
2. **E2E:** adicionar os cenários da DANFE e executar a suíte em ambiente que permita iniciar o servidor na porta 3200. Os E2E existentes não foram alterados.
3. **Revisão visual:** conferir em 375 px ausência de corte/rolagem lateral, rótulos e seletor nativo de arquivo, foco, avisos, estado de espera e escolha de câmera/galeria no celular. O sandbox impediu a inspeção no servidor real; não declaro essa revisão aprovada.

Nenhuma dependência ou alteração dos contratos/API é necessária para a implementação entregue.

## Rodada 2

### O que mudou

- Os dois campos de arquivo foram substituídos pelo `Button` **Enviar a nota (XML, PDF ou foto)**. Ele abre um único input com `className="hidden"`, atributo `hidden`, `accept={RECEIPT_NOTE_ACCEPT}` e rótulo igual ao texto do botão, sem `capture`.
- Ajuda completa associada por `aria-describedby`; quando a IA está desligada, o aviso é acrescentado à ajuda, sem substituí-la.
- `receiptNoteFileProblem` valida todos os arquivos antes de qualquer leitura. `receiptNoteFileKind` encaminha XML ao leitor local e PDF/foto à fachada existente. Erros dos dois caminhos usam um único alerta junto ao botão, com `aria-invalid`, descrição associada e foco no botão.
- Durante a leitura de PDF/foto, o botão fica desabilitado e mostra **Lendo a nota…**, com `aria-busy` pelo estado `loading` do primitivo. A animação respeita redução de movimento.
- Depois de uma leitura válida, **Arquivo: nome.ext** aparece abaixo do botão. O nome fica apenas no estado local e é limpo na próxima seleção; nenhuma persistência foi adicionada.
- Mantidos o preenchimento compartilhado, as mensagens do XML/DANFE, os avisos de unidades comerciais, as parcelas e a confirmação humana. Uma única `importGeneration` protege dados, mensagens, erros, nome do arquivo e estado de espera contra respostas antigas.
- Removidos os mocks parciais da fachada nos cinco arquivos de teste. Em `receipt-document.test.tsx`, permanecem somente os spies necessários para controlar respostas e conferir chamadas.
- Atualizados os rótulos nos testes de XML. Os **23 casos** de `receipt-document.test.tsx` cobrem também arquivo não aceito sem chamar XML/API, foco e descrição do erro, seletor oculto, abertura por teclado, nome do arquivo, alerta compartilhado e concorrência XML→PDF/PDF→XML com sucesso ou falha antigos.

### Decisões

- O componente `receipt-document.tsx` concentra a mudança; não foi necessário alterar o formulário nem `draftFields`.
- O botão usa altura automática, largura máxima e quebra de texto; o nome do arquivo também permite quebra. Isso evita impor largura mínima ao bloco. A inspeção real em **375 px** continua pendente: o servidor E2E não pôde iniciar no sandbox.
- Os testes de concorrência entregam eventos de seleção diretamente ao input, inclusive para simular um evento já em trânsito quando o botão está desabilitado. O fluxo normal mantém botão e seletor desabilitados durante a leitura da DANFE.
- O atributo `hidden` complementa a classe, inclusive sem CSS carregado. Os testes de componente usam o evento de seleção nativo, sem simular clique em um campo invisível.
- Não houve alterações em fachada, auxiliares de arquivo, mocks compartilhados, contratos, E2E, dependências ou segurança. Sem commits, acesso a serviços externos ou dados de documento em console, storage ou URL.

### Comandos e resultados

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado. |
| `pnpm --filter @sl/web typecheck` | Aprovado na execução final. |
| `pnpm --filter @sl/web test` | Aprovado: **174 arquivos, 3.083 testes**, em 28,55 s. O travamento da primeira rodada não ocorreu. |
| `pnpm --filter @sl/web exec vitest run tests/stock/receipt-document.test.tsx tests/stock/receipt-installments.test.tsx tests/stock/screens.test.tsx tests/stock/final-review-screens.test.tsx tests/stock/owner-decisions-screens.test.tsx --maxWorkers=2` | Aprovado: **5 arquivos, 104 testes**. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox: `listen EPERM: operation not permitted 0.0.0.0:3200`. Nenhum E2E executado. |
| `git diff --check` | Aprovado. |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0066` | Aprovado: 7 arquivos, todos no escopo da T-0066. |

As execuções intermediárias apontaram um erro de sintaxe durante a edição, diferenças da simulação de upload no JSDOM e a opção `exact` do Playwright usada indevidamente em consultas do Testing Library; todos foram corrigidos. As consultas por nome em string do Testing Library já conferem o nome completo. A suíte completa terminou com código zero, com os avisos existentes sobre `vite-tsconfig-paths` e `HTMLCanvasElement.getContext()` sem o pacote canvas.

### Solicitações ao Claude

- Executar os E2E e conferir visualmente a tela em 375 px, incluindo foco, quebra de rótulo/nome longo e ausência de rolagem lateral. A limitação de ambiente permanece; não declaro essas verificações aprovadas.
- A solicitação anterior sobre o mock global foi resolvida pelo ajuste do Claude: os testes agora utilizam o setup compartilhado e a suíte completa passa.
