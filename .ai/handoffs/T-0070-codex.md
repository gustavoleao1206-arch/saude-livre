# T-0070 — Carteira de vacinas do adulto

## O que mudou

- Escolha “Modelo do cartão”, com botões de estado `aria-pressed`, agrupados por `fieldset`/`legend`. O padrão usa `defaultVaccinationCardModel` com a data no fuso da unidade ativa. A escolha fica apenas no estado e é repassada à impressão.
- Novo `adult-vaccination-card.tsx`: capa local com nome e nascimento nas coordenadas fornecidas, nome com reticências, quadro branco preservado, sem CPF ou outros dados da capa infantil.
- Frente com seis colunas e verso com nove, quatro linhas por coluna, espaços e células sem conteúdo conforme os contratos. Cabeçalhos `th scope="col"`, grupos e botões nomeados, “sem registro” acessível.
- Aplicações mostram a data no fuso da unidade aplicadora, lote, unidade e assinatura profissional. Doses externas mostram a data civil, lote e origem em Unid., com assinatura vazia. Pneumo e Outras identificam a vacina. Excedentes usam a aparência da lista infantil.
- Encaixe feito exclusivamente por `placeOnAdultVaccinationCard`, incluindo as doses externas transformadas por `externalDoseCardEntry`.
- Formulário passou de `slot` para `target`. Pneumo aceita as duas linhas ativas do catálogo e oferece essas duas linhas fora do catálogo; Outras começa com nome vazio e envia `cardGroup: null`.
- O cartão infantil conserva a apresentação e os valores anteriores. Seu Adicionar converte o espaço com `vaccinationCardSlotTarget`. Os testes antigos conservam todas as expectativas; apenas selecionam Infantil nos cenários que usam pacientes adultos sintéticos.
- Histórico continua sendo carregado pela abertura da aba existente. Nenhuma persistência de modelo/aba em URL ou storage, nem registro de dados pessoais no console.

## Decisões de apresentação

- As prévias de frente e verso fornecidas foram abertas e inspecionadas. Foram lidos os contratos 0.45.0, seu teste e os guias locais de CSS e imagens do Next.js.
- Cada coluna é uma tabela semântica. Até 599 px há um bloco por linha; de 600 a 899 px, dois; de 900 a 1199 px, três. As células excedentes desaparecem apenas nesse modo. A capa vem antes das grades.
- A partir de 1200 px a grade da frente fica à esquerda da capa, na proporção 188:92, e o verso abaixo. CSS subgrid mantém cabeçalhos e quatro linhas alinhados entre colunas, permitindo crescimento do conteúdo na tela. Colunas com `minmax(0, 1fr)`, quebra de palavras e capa limitada ao contêiner evitam largura mínima imposta.
- As cores do modelo estão em variáveis CSS. Na tela há uma camada preta de 40% sobre o degradê para garantir contraste do texto branco, especialmente sobre o turquesa. Na impressão essa camada é retirada e o degradê usa exatamente as quatro cores solicitadas.
- Fonte do sistema no modelo adulto. Nenhuma fonte, imagem externa ou dependência adicionada.

## Impressão

- Reaproveita a página nomeada A4 paisagem com margem de 8 mm e ajuste exato de cores.
- Cada lado ocupa uma área útil de 281 × 194 mm, com a faixa de 280 × 88 mm centralizada nos dois eixos. Frente: grade de 188 mm e capa de 92 mm. Verso: nove colunas iguais. Cabeçalho de 15 mm e quatro linhas de 18,25 mm.
- A capa conserva a proporção 1045/975, centralizada verticalmente dentro da faixa.
- O modo de impressão força as grades completas, independentemente da largura da janela, remove Adicionar e os títulos auxiliares de tela. A lista de excedentes começa na folha seguinte somente quando existe.
- A descrição da janela acompanha o modelo escolhido. A preparação continua aguardando `decode()` de todas as imagens e as fontes antes de `window.print()`.

## Validação executada

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0; geração de tipos e TypeScript concluídos. |
| `pnpm --filter @sl/web test` | Aprovado, saída 0: 180 arquivos, 3.165 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `pnpm --filter @sl/web exec vitest run tests/applications/adult-vaccination-card.test.tsx tests/applications/vaccination-card-add.test.tsx` | Aprovado: 2 arquivos, 23 testes. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`. |
| Inicialização local do Chromium via Playwright, sem servidor | Bloqueada no ambiente: processo encerrado com erro fatal `mach_port_rendezvous_mac`. Sem captura visual produzida. |
| `git diff --check` | Aprovado. |

As primeiras passagens encontraram um tipo booleano indevido no nome fora do catálogo, opções de consulta inválidas nos testes e cenários infantis que precisavam selecionar o modelo. Tudo foi corrigido antes dos resultados finais acima. A suíte emite avisos existentes de canvas não implementado no jsdom e de `vite-tsconfig-paths`; eles não impediram a aprovação.

Cobertura nova: limiar dos 18 anos e data local diferente de UTC; menor e nascimento ausente; troca e ausência de persistência; capa; ordem dos cabeçalhos; quantidade de espaços e células vazias; aplicações e doses externas; identificação da vacina nas colunas compartilhadas; excedentes e dose anulada; Pneumo D2 e escolha de linha; Outras com nome livre e linha nula; impressão do modelo selecionado e espera da imagem.

## Para o Claude

- Executar/adaptar os E2E sob sua responsabilidade, incluindo os cenários infantis de pacientes adultos que agora precisam escolher Infantil.
- Revisar visualmente a página completa a 375, 768 e 1440 px, com nomes longos e registros preenchidos, e confirmar ausência de rolagem lateral. Não foi possível medir isso em um navegador neste sandbox.
- Conferir a impressão/PDF real: duas folhas sem excedentes, terceira com excedentes; centro e dimensões da faixa; alinhamento frente/verso; posição do nome/nascimento e legibilidade com dados longos nas células. A paginação física não foi validada aqui.
- Validar o modelo e as colunas com o responsável técnico, conforme a nota apresentada na tela.

## Escopo e solicitações

Somente os cinco arquivos de implementação autorizados, testes em `tests/applications/**` e este relatório foram alterados/criados. Contratos, fachada, mocks, `src/lib`, arquivos públicos, E2E e configurações permaneceram intactos. Sem commits, rede ou novas dependências. Nenhuma solicitação de alteração de contrato ou dependência.
