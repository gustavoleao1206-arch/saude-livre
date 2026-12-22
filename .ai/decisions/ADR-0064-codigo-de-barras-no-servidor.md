# ADR-0064 — Código de barras da foto lido no servidor

- **Situação:** aceita em 22/12/2026. Amplia a ADR-0037 (leitura de documentos) sem mudar contrato, banco nem tela.
- **Pedido do proprietário (22/12/2026):** a leitura por IA está desligada em produção (`DOCUMENT_READER=disabled`, o
  padrão até a chave da Anthropic ser entregue). Pergunta: **sem pagar, o que dá para fazer?**
- **Resposta:** cobrir a foto no caminho grátis. O boleto, a conta de consumo e a DANFE já trazem no papel um código de
  barras com tudo o que o lançamento precisa de dinheiro e de data; faltava quem o lesse.

## 1. O problema

A leitura grátis da ADR-0037 só olhava o **texto do PDF**. Para fotos, o código de barras era procurado **na tela**,
pelo `BarcodeDetector` do navegador:

| Navegador | `BarcodeDetector` | Resultado com a foto, antes desta ADR |
|---|---|---|
| Chrome e Edge (desktop e Android) | sim | o código era lido |
| Firefox | não | nada; só a IA resolvia |
| Safari (macOS e iOS) | não | nada; só a IA resolvia |

Com a IA desligada, a foto tirada no iPhone do balcão não preenchia nada: o aviso `ai_disabled` e o formulário em
branco. É exatamente o caso que mais aparece na conta a pagar (o fornecedor manda a foto no WhatsApp).

## 2. A decisão

Ler o código de barras **no servidor**, dentro do caminho grátis, para os tipos de imagem aceitos.

- **Biblioteca:** `zxing-wasm` 3.1.8 (MIT, publicada em 24/11/2026 — passa a idade mínima de 14 dias do
  `pnpm-workspace.yaml`, sem scripts de instalação, com proveniência SLSA e uma única dependência, `@types/emscripten`,
  que é só de tipos). É o ZXing-C++ compilado para WebAssembly: **roda no próprio container**, sem binário nativo, sem
  compilação na instalação e sem chamada externa.
- **O arquivo do WebAssembly vem do `node_modules`** (`zxing-wasm/reader/zxing_reader.wasm`, ~946 KB), carregado pelo
  `prepareZXingModule({ overrides: { wasmBinary } })`. O padrão da biblioteca é buscá-lo numa CDN (jsDelivr): isso seria
  uma chamada externa a cada subida da API e um ponto de falha fora da VPS. Fica proibido.
- **Formatos lidos:** `ITF` (boleto e arrecadação, 44 dígitos) e `Code128` (a chave de acesso da DANFE). Nada mais: o
  QR Code do Pix e o GTIN da caixa da vacina não entram aqui.
- **Filtro de tamanho:** só 44, 47 e 48 dígitos. O GTIN-14 da caixa, que aparece na mesma foto do recebimento, é
  descartado antes de chegar às regras.
- **Nada é confiado por ter vindo do código:** os dígitos entram no mesmo `findDocumentCodes` que já lê o texto do PDF,
  com os dígitos verificadores do boleto, da arrecadação e da chave da NF-e. O que não confere é descartado.
- **A origem do rascunho continua `local`:** o contrato (`DOCUMENT_READING_SOURCES`) não muda, a tela não muda e o
  `packages/contracts` não sobe de versão.

### O que a foto passa a preencher, de graça

| Documento | Campos |
|---|---|
| Boleto | código de pagamento, **valor** e **vencimento** (pelo fator de vencimento) |
| Conta de consumo e guia de tributo | código de arrecadação e, quando o segmento tem valor efetivo, o **valor** |
| DANFE | chave de acesso → **CNPJ do emitente** (casa com o fornecedor cadastrado), número, série e mês |

Descrição e categoria seguem como antes: à mão, ou pela IA quando o proprietário a ligar.

## 3. Limites aceitos

- **WebP não é lido.** O leitor de imagem embutido no WebAssembly (stb_image) abre JPEG e PNG, não WebP. Um WebP volta
  sem código, como antes — o tipo continua aceito pelo resto da leitura e pela IA.
- **PDF escaneado continua fora.** Rasterizar página de PDF exigiria outra dependência, maior; o ganho é menor que o da
  foto (o PDF que o fornecedor manda quase sempre tem texto). Fica para outra ADR, se aparecer a necessidade.
- **Foto ruim continua ruim.** Borrão, código cortado na margem ou vinco em cima das barras não são lidos. A leitura
  está com `tryHarder`, `tryRotate`, `tryInvert` e `tryDownscale`, que é o que dá para fazer sem tratar a imagem.
- **Custo de máquina:** o módulo sobe uma vez por processo (~1 MB) e fica; a leitura de uma foto de celular ficou em
  dezenas de milissegundos nos testes. Na VPS de uma réplica (1,5 CPU), é desprezível perto da leitura por IA.

## 4. Segurança e LGPD

- O arquivo continua **só em memória**, nesta requisição: nunca vai para log, auditoria ou disco. A auditoria segue
  gravando apenas tipo, tamanho, origem, avisos e campos preenchidos — nunca o conteúdo.
- O que o módulo devolve é uma **lista de dígitos**, não texto livre do documento: não há caminho para um documento
  mandar instrução a nada.
- **Nenhum dado sai da VPS**: a leitura é local, ao contrário da leitura por IA.
- Falha do leitor (imagem corrompida, formato que não abre) devolve lista vazia; a leitura segue como antes. Nenhum
  erro novo chega ao operador.

## 5. Consequências

- A foto do boleto passa a funcionar no Safari e no Firefox, não só no Chrome.
- O caminho `ai_disabled` deixa de significar "formulário em branco" para o caso mais comum.
- Ligar a IA (ADR-0037) continua valendo para o que o código de barras não dá: descrição, e os itens, lotes e validades
  da DANFE no recebimento. O pré-requisito do proprietário segue o mesmo (conta paga na Anthropic e `ANTHROPIC_API_KEY`
  + `DOCUMENT_READER=anthropic` no Coolify).
