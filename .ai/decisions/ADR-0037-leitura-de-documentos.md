# ADR-0037 — Leitura de documentos para digitar o mínimo

- **Situação:** aceita (03/12/2026); etapa 2 entregue em 04/12/2026 (contratos 0.41.0).
- **Pedido do proprietário (03/12/2026):** "INCLUA NOS MODULOS BOTOES ONDE O OPERADOR DIGITE O MINIMO POSSIVEL.
  EXEMPLO: CONTAS A PAGAR ELE ENVIARA O PDF OU FOTO E O SISTEMA IRÁ CADSTRAR DE FORMA AUTOMATICA".
- **Respostas do proprietário (03/12/2026):**
  - leitura: **"Grátis + IA boa"**. Primeiro, a leitura sem custo do código do boleto e da chave da nota. Quando ela não
    basta, a IA Claude Opus 5.5, paga por documento (cerca de US$ 0,05);
  - telas, além de Contas a pagar: **Despesas fixas, Cadastro de fornecedor, Recebimento de estoque e "Cartão de Vacina
    autorizado pelo paciente ou responsável"**.

## Decisão

1. **O sistema preenche, a pessoa confere e salva.** A leitura devolve um **rascunho**: nada é gravado sozinho.
   - A tela abre o formulário de sempre já preenchido, com os campos lidos marcados ("lido do documento"). A pessoa
     confere e salva com um clique.
   - As regras de sempre continuam: a conta a pagar precisa da aprovação de outra pessoa (decisão 12 do M06), o
     recebimento continua com a conferência dos lotes, e a API valida tudo de novo, como se tivesse sido digitado.
   - Motivo: a IA pode errar um dígito, e um boleto pago errado é dinheiro perdido. A conferência custa um olhar. O
     cadastro manual levava minutos.
2. **A leitura grátis vem primeiro.** É local, sem custo e exata:
   - **Boleto bancário:** o código de barras (44 dígitos) ou a linha digitável (47), padrão FEBRABAN. Dão o banco, o
     valor e o vencimento, com o fator de vencimento reiniciado em 22/02/2025. Os dígitos verificadores são conferidos
     (módulo 10 por campo e módulo 11 geral). Um código com dígito errado é recusado: nunca preenche com ele.
   - **Arrecadação** (contas de consumo e tributos, começa com 8): 44 ou 48 dígitos. Dá o segmento e o valor, quando
     o código o traz. Os dígitos verificadores são de módulo 10 ou 11, conforme o 3º dígito. O vencimento não vem no
     código.
   - **NF-e:** a chave de acesso (44 dígitos, módulo 11) dá a UF, o mês, o CNPJ do emitente, o modelo, a série e o
     número. O XML dá tudo, inclusive as duplicatas. O recebimento de estoque já lê o XML no navegador
     (`lib/nfe/read-nfe-xml.ts`).
   - **De onde vem o código:**
     - a pessoa passa o leitor de código de barras ou cola a linha digitável num campo só, e a tela lê na hora, com as
       funções do contrato (`@sl/contracts`, iguais na tela e na API);
     - na foto, o navegador tenta ler o código de barras (`BarcodeDetector`, quando o navegador tem);
     - no PDF, a API procura o texto da linha digitável e da chave com um leitor de texto de PDF próprio, sem
       dependência nova. Ele só aceita o que passa nos dígitos verificadores. A linha digitável (47 ou 48 dígitos) tem
       vários dígitos verificadores e é segura; o código de barras solto (44 dígitos) tem um só, e um número qualquer
       de 44 dígitos passa nele por acaso em cerca de 1 vez em 50 (a moeda precisa ser 9, e a chave válida da nota não
       vale como boleto). Por isso o rascunho é sempre conferido.
   - **O fornecedor:** um CNPJ válido no texto do PDF, ou o emitente da chave da nota, é procurado entre os
     fornecedores cadastrados. A categoria sugerida é a da última conta desse fornecedor.
3. **A IA entra quando a leitura grátis não basta:** faltou o valor, o vencimento ou quem recebe, ou o documento é uma
   foto sem código legível.
   - **Modelo:** Claude Opus 5.5 (`claude-opus-5-5`), da Anthropic, pela biblioteca oficial `@anthropic-ai/sdk`. É uma
     dependência nova, autorizada pela escolha do proprietário, na versão 1.10.0, que passa na idade mínima de 14 dias.
     Esforço `low` (extração simples) e saída estruturada (`output_config.format`, um esquema JSON fixo).
     O **fallback do servidor** (`fallbacks: "default"`) fica ligado: se o modelo recusar, outro modelo da Anthropic
     termina a mesma leitura.
   - **Provedor:** `DOCUMENT_READER=disabled|simulated|anthropic`, no mesmo modelo do `MAIL_PROVIDER` e da consulta
     do CNPJ (ADR-0022).
     - O padrão é `disabled`: só a leitura grátis, e a tela diz que a leitura por IA não está ligada.
     - `simulated` serve só fora de produção, com documentos sintéticos (testes e E2E). Recusa o arquivo sem o
       marcador do documento de teste.
     - `anthropic` exige `ANTHROPIC_API_KEY`, um segredo que o dono da VPS define. A conta paga na Anthropic é do
       proprietário.
   - **O arquivo:**
     - PDF, JPEG, PNG ou WebP, até 5 MB. A tela reduz a foto antes de enviar;
     - é lido em memória e mandado à Anthropic na mesma requisição, como a importação (ADR-0033). Nunca é gravado no
       servidor, em log ou na auditoria.
   - **O pedido à IA:** um texto fixo do servidor. O conteúdo do documento é dado, não instrução: a IA não tem
     ferramentas e só devolve o esquema. Uma "instrução" escrita no documento não muda nada além de um campo do
     rascunho, que a pessoa confere.
   - **O que a IA devolve passa pelas regras locais:**
     - o código do boleto e a chave da nota precisam passar nos dígitos verificadores;
     - o valor e o vencimento do código valem mais que os lidos;
     - o CNPJ precisa ter os dígitos certos e as datas precisam existir;
     - o que não confere volta vazio, com o aviso do motivo.
   - **Limites de custo:**
     - por rede, **300 leituras por IA por mês** (padrão), que o administrador ajusta em Configurações;
     - por pessoa, **30 por hora**;
     - ao bater o limite, a leitura grátis continua, e a tela avisa que a IA volta no mês seguinte ou na hora seguinte;
     - o limite por pessoa usa os contadores de uso de sempre (`usage_counters`, contador `document_ai_read`);
     - o limite do mês não cabe neles, porque as janelas de 1 hora são apagadas depois de 25 horas. Cada leitura por
       IA grava uma linha na tabela nova `document_ai_reads`: rede, pessoa, unidade, quando, tela, tokens e custo
       estimado, nunca o conteúdo. O mês é o do horário de Brasília. A mesma tabela dá ao administrador o uso e o custo
       do mês (`GET /settings/document-reading`).
   - **Auditoria:** `document.read`, com:
     - a tela (`finance_title`, que cobre também as despesas fixas, `stock_receipt` ou `vaccine_card`);
     - a fonte (`local` ou `ai`), o tipo (boleto, arrecadação, nota ou outro) e o tamanho;
     - os tokens e o custo estimado em dólares;
     - nunca o conteúdo, o valor, o fornecedor ou o código.
   - **LGPD:** a Anthropic é operadora (art. 39) só no caminho da IA.
     - Contas, notas e boletos têm, quase sempre, dado de empresa. Quando trazem dado de pessoa física (o CPF de um
       prestador), o rascunho o mostra só à pessoa que enviou.
     - Antes do cartão de vacina (item 8), é preciso pedir à Anthropic a retenção zero de dados (ZDR) e citar a
       operadora na política de privacidade.
4. **Contas a pagar** (`POST /finance/titles/read-document`, `finance.write` na unidade, envio do arquivo cru):
   - devolve `FinanceTitleDocumentDraft`: fornecedor encontrado (ou o CNPJ e o nome lidos, para cadastrar), número,
     descrição, vencimento, valor, código de pagamento, categoria sugerida, fonte e avisos;
   - o título passa a guardar o **código de pagamento** (`paymentCode`: a linha digitável, ou o código da
     arrecadação, já conferido), para quem paga copiar. É opcional na criação e na edição, e a API confere os dígitos
     verificadores;
   - o XML da NF-e não vai à API: a tela o lê na hora, sem custo, com o leitor que o recebimento de estoque já usa
     (`lib/nfe/read-nfe-xml.ts`). Com várias duplicatas, o rascunho traz a primeira e avisa quantas são;
   - o código lido pela câmera ou pelo leitor de código de barras na tela vale mais que o lido pela IA.
5. **Despesas fixas:** a mesma leitura, quando o fornecedor ou o CNPJ é de um modelo de despesa fixa ativo, devolve
   também `recurringMatch`: o modelo e o título do mês, já gerado.
   - A tela oferece "Atualizar a conta de <modelo> de <mês>": valor (pela regra de "a conferir" de sempre),
     vencimento e código de pagamento.
   - Sem título do mês gerado, oferece o lançamento avulso.
6. **Cadastro de fornecedor** (`POST /suppliers/cnpj-lookup`, `suppliers.manage` de rede): a pessoa digita só o
   CNPJ (no corpo, nunca na URL).
   - Já cadastrado na rede (ativo ou não), volta o cadastro (`existing`), sem consultar a Receita.
   - Senão, a consulta da Receita que já existe para as empresas da rede (ADR-0022, BrasilAPI, grátis) devolve
     (`receita`) a razão social, o nome fantasia, a situação, a cidade e a UF. O fornecedor não guarda endereço; o
     contato comercial continua digitado (o cartão não traz contato: o QSA, o telefone e o e-mail não são lidos).
   - Até `SUPPLIER_CNPJ_LOOKUPS_PER_HOUR` (60) consultas à Receita por pessoa por hora (`supplier.cnpj_lookup_limit_reached`).
   - Com a situação diferente de "ativa", a tela avisa.
   - Nada é gravado: o cadastro continua pela rota de sempre (`POST /suppliers`), auditado ali.
7. **Recebimento de estoque pela foto ou PDF da nota (DANFE)**, quando não há o XML (`POST
   /stock/receipts/read-document`): devolve o mesmo `NfeDraft` da leitura do XML.
   - A chave vem do código de barras ou do texto, conferida pelos dígitos. Os itens, os lotes e as validades vêm
     pela IA.
   - A conferência de lotes de sempre segue, e a API confere de novo.
   - Fica para a **segunda etapa**, depois de Contas a pagar.
   - **Como ficou (etapa 2, contratos 0.41.0, 04/12/2026):**
     - `stock.receive` na unidade ativa. O corpo é o próprio arquivo (PDF, JPEG, PNG ou WEBP, até 5 MB), como na conta
       a pagar. Devolve `StockReceiptDocumentDraft`: a leitura, o `NfeDraft` e a sugestão do produto de cada item.
       Mais `GET /stock/receipts/read-document/status`. Nada é recebido.
     - A chave vem de graça do texto do PDF (e, na foto, do código de barras lido no navegador, quando ele tem o
       leitor). A IA é chamada sempre que pode, porque só ela lê os itens, os lotes e as validades. A chave da IA só
       vale se passar nos dígitos verificadores.
     - Com a chave, o número, a série e o emitente vêm dela (aviso `nfe_fields_from_key` quando os lidos diferem). A
       data de emissão fora do mês da chave volta vazia.
     - Cada valor lido é conferido aqui: o CNPJ pelos dígitos, o lote normalizado e no padrão do recebimento, a
       validade e a fabricação como datas reais (o mês sozinho vira o último dia na validade e o primeiro na
       fabricação), os valores em reais e as quantidades.
     - O que não confere volta vazio e vira aviso. Os avisos gerais são códigos do contrato; os de cada campo, frases
       em `nfe.warnings` que citam o item, nunca o valor lido.
     - Limites: até 60 itens, 20 lotes por item e 60 duplicatas.
     - O produto sugerido sai do catálogo ativo da rede: pelo GTIN, depois pelo registro na ANVISA, depois pelo nome
       comercial que aparece na descrição, quando só um bate.
     - Os mesmos limites da IA (o do mês é da rede e vale para as duas telas). O registro fica em `document_ai_reads`
       com `screen: 'stock_receipt'`.
     - A auditoria `document.read` acrescenta só se a chave foi lida e quantos itens e lotes. **Sem migração** (a
       restrição da tabela já aceitava `stock_receipt`).
     - O uso comum da IA (limites, chamada e registro) passou para `DocumentAiService`. A limpeza dos valores passou
       para `core/documents/document-values.ts`, usada pelas duas telas.
     - A tela (T-0066, Codex) ganha o botão "Ler a nota (foto ou PDF)" ao lado do XML e preenche o formulário com o
       mesmo `draftFields`.
8. **Cartão de vacina, só com a autorização do paciente ou do responsável** (terceira etapa):
   - finalidade nova de consentimento, "Leitura do cartão de vacina por inteligência artificial", registrada pela tela
     de consentimentos de sempre. No menor, quem autoriza é o responsável legal;
   - sem a autorização ativa, a rota recusa e a tela nem mostra o botão;
   - o lugar das doses já existe: o **histórico externo** (ADR-0014, M08 item 9, `POST /patients/:id/external-doses`),
     que entra no cartão e na situação vacinal marcado como de outro local, sem estoque e sem ir para a RNDS como
     aplicação da rede. A leitura devolve a lista de doses como rascunho (vacina do catálogo quando o nome bate, dose,
     data, local, lote, fonte "Cartão ou caderneta de vacinas"); a atendente confere linha a linha e salva pela rota de
     sempre;
   - exige também a retenção zero na Anthropic e os documentos da LGPD (política de privacidade com a operadora);
   - esta exceção à regra do projeto ("dados pessoais e clínicos nunca em prompts") vale **só** para este caminho, com
     o consentimento específico (LGPD, art. 11, I).

## Consequências

- **Custo:** cerca de US$ 0,05 por leitura por IA (Opus 5.5: US$ 4 por milhão de tokens de entrada e US$ 20 por milhão
  de saída; um documento de 1 ou 2 páginas fica em torno de 6 mil tokens de entrada e mil de saída). Com 200 contas
  por mês, cerca de US$ 10. A leitura grátis não custa nada. O limite mensal por rede segura o teto.
- **Pré-requisito do proprietário para ligar a IA em produção:** criar a conta paga na Anthropic e entregar a chave ao
  dono da VPS (`ANTHROPIC_API_KEY` e `DOCUMENT_READER=anthropic`). Até lá, só a leitura grátis.
- **Migração:**
  - a coluna `payment_code` nos títulos (a linha digitável, só dígitos: 47 do boleto ou 48 da conta), só na conta a
    pagar, com um gatilho que só deixa mudar o código do título manual, do recebimento ou da carga, sem baixa e não
    cancelado;
  - os contadores novos em `usage_counters` (`document_ai_read` e `supplier_cnpj_lookup`) e a tabela
    `document_ai_reads`, com RLS, na exportação e na eliminação da rede (ADR-0027 e ADR-0034);
  - o limite mensal na rede (`tenants.document_ai_reads_per_month`, de 0 a 10.000; 0 desliga a IA na rede), nas
    Configurações de segurança.
  - Por ter migração, a publicação segue o protocolo do dono da VPS (backup antes).
- **Etapas:**
  1. leitor comum (grátis e IA), Contas a pagar, Despesas fixas e fornecedor pelo CNPJ;
  2. recebimento de estoque pela DANFE;
  3. cartão de vacina, depois das decisões do item 8.
