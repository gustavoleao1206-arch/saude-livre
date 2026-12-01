# ADR-0032 — Exportação contábil mensal por CNPJ (M13, item 7, decisão F6)

- **Status:** aceito (01/12/2026, Claude). O número pode mudar na junção.
- **Decisão do proprietário (F6, 22/11/2026):** "exportação mensal por CNPJ (planilha CSV dos lançamentos e o XML das notas); a integração direta com o sistema do escritório fica para depois".
- **Documento:** `.ai/architecture/M13-fiscal.md`, seção 5.
- **Contratos:** 0.32.0 (provisório; `fiscal-export.ts`).
- **Base:** ADR-0011 (livro-razão financeiro), ADR-0015 (NFS-e), ADR-0020 §5 (XML cifrado) e ADR-0021 §4 (exportação dos relatórios).

## Contexto

- O contador do Lucro Real (F7) precisa, todo mês e por CNPJ: as notas emitidas e canceladas, o dinheiro recebido, as contas a pagar e pagas, e o razão das contas (banco, caixa, cofre).
- Os dados já existem: `fiscal_documents`, `sale_payments`, `sale_refunds`, `finance_titles`, as baixas e o livro-razão `finance_movements`.
- O XML autorizado da NFS-e fica cifrado em `fiscal_documents.nfse_xml_sealed` (ADR-0020 §5).
- Não há gerador de ZIP no projeto. A política do `pnpm-workspace.yaml` desaconselha dependência nova sem necessidade.

## Decisão

### 1. Uma rota, um ZIP

- `GET /fiscal/accounting-export?legalEntityId=<uuid>&month=AAAA-MM` devolve `application/zip`:
  - `Content-Disposition: attachment; filename="exportacao-contabil_<CNPJ>_<AAAA-MM>.zip"`. O CNPJ é o da empresa, sem máscara; nenhum dado pessoal no nome nem na URL;
  - `Cache-Control: no-store`;
  - CSRF também na leitura (`RequireCsrfOnRead`), como os downloads do XML e dos relatórios: um link de outro site não exporta em nome de quem está logado.
- `GET /fiscal/accounting-export/options` lista os CNPJs da rede (id, CNPJ, razão social) com o mês mais recente que se pode pedir e o mês sugerido (o anterior). Serve à tela, porque quem exporta pode não ter `fiscal.settings.manage`.
- **Nada em disco.** O pacote é montado na memória e enviado só depois de pronto e auditado: uma falha no meio dá um problema normal, nunca um arquivo cortado.
- **Uma foto só.** Todas as leituras correm numa transação `REPEATABLE READ`, somente leitura, com `statement_timeout` de 30 s, de modo que os arquivos batem entre si.
- **Limites:**
  - 10 exportações por pessoa por hora (`FISCAL_EXPORTS_PER_HOUR`), no contador de uso `fiscal_export` do M02. Acima disso, `fiscal.export_limit_reached` (429, com `retryAfterSeconds`);
  - até 20.000 notas por pacote (`FISCAL_EXPORT_MAX_DOCUMENTS`). Acima disso, `fiscal.export_too_large` (422), antes de ler os XML. A rede de hoje emite poucas centenas por mês.

### 2. O ZIP feito à mão (`core/export/zip-writer.ts`)

- O formato é o ZIP clássico (PKWARE APPNOTE 6.3): cabeçalho local, dados, diretório central e o registro final.
- **Compressão:** cada arquivo vai em *deflate* (`node:zlib`, `deflateRawSync`), que já é do Node, ou em *store* quando comprimir não ajuda. Nenhuma dependência nova.
- **CRC-32:** `zlib.crc32` do Node (a partir do 22.2; o projeto usa o 26).
- **Nomes:** UTF-8 (bit 11) e relativos. Não aceitam `/` no começo, `..`, `\` nem repetição.
- **Data e hora DOS** no fuso da exportação.
- **Sem ZIP64:** recusa mais de 65.535 arquivos ou mais de 4 GB, o que o teto de notas já evita.
- **Testes:** o arquivo é aberto por dois leitores independentes, o `unzip -t` (Info-ZIP) e o `zipfile` do Python, que conferem o CRC de cada arquivo.

### 3. A competência: o mês, no fuso da unidade

- O mês é `AAAA-MM`, de 2020-01 até o mês corrente. O mês corrente é o mais adiantado entre os fusos das unidades do CNPJ. Mês futuro ou mal escrito dá `validation_failed` em `month`.
- **Cada linha conta no mês da sua unidade:**
  - as colunas que já são datas (o dia do pagamento, da baixa, da emissão do título e do movimento) são o dia local e entram como estão;
  - os instantes (emissão e cancelamento da nota, devolução feita, estorno de baixa) são convertidos com o fuso da unidade da linha.
- O mês corrente sai parcial, e o `LEIA-ME.txt` avisa que o mês está em andamento.

### 4. O formato dos CSV

- Como na exportação do M12 (ADR-0021 §4):
  - BOM UTF-8, separador `;` e fim de linha CRLF;
  - valores com vírgula decimal, sem separador de milhar e com sinal quando há;
  - proteção contra fórmula: apóstrofo antes de `= + - @`, e aspas quando o texto tem `;`, aspas ou quebra de linha. É a mesma função do M12, `reportCsvText`.
- **Diferente do M12:**
  - **uma só linha de cabeçalho**, sem o bloco de rótulos, para a importação no sistema do escritório. Os dados do pacote ficam no `LEIA-ME.txt`;
  - **datas em `AAAA-MM-DD`**, sem ambiguidade para a importação. O M12 usa `dd/mm/aaaa`, porque é feito para ler no Excel;
  - **CPF e CNPJ com a máscara** (`000.000.000-00`, `00.000.000/0000-00`), para o Excel não comer os zeros à esquerda.

### 5. O conteúdo do pacote

```
exportacao-contabil_<CNPJ>_<AAAA-MM>.zip
├── LEIA-ME.txt               CNPJ, competência, quem gerou e quando, contagens, totais e avisos
├── notas-fiscais.csv
├── recebimentos.csv
├── contas-a-pagar.csv
├── livro-razao.csv
├── saldos-das-contas.csv
└── xml/
    ├── autorizadas/NFSe-<número>_<chave>.xml
    └── canceladas/NFSe-<número>_<chave>.xml
```

Cada CSV é um arquivo de **lançamentos**: uma linha por evento do mês, nunca o estado de um cadastro. A coluna **Tipo** separa os eventos.

#### 5.1 `notas-fiscais.csv`: as NFS-e do mês

- **Quais:** as notas do CNPJ autorizadas ou canceladas cuja emissão ou cujo cancelamento caiu no mês. A nota emitida em outubro e cancelada em novembro aparece em novembro, como cancelada.
- **Fora do CSV:** as notas na fila e as rejeitadas, que não têm número. O `LEIA-ME.txt` conta as do mês, para o contador saber se falta nota.
- **Colunas:**
  - Número, Chave de acesso, Ambiente, Situação, Data de emissão, Data do cancelamento, Unidade e Venda;
  - Código do serviço, Valor do serviço, Alíquota do ISS (%), ISS, Alíquota da CBS (%), CBS, Alíquota do IBS (%) e IBS;
  - Tipo do tomador, CPF ou CNPJ do tomador e Nome do tomador (empresa);
  - XML no pacote.
- **Ambiente:** "Produção", "Produção Restrita (sem valor fiscal)" ou "Simulada (sem valor fiscal)". A nota de teste aparece marcada, e não escondida.
- **Tomador:**
  - pessoa: o CPF, decifrado do cadastro (ADR-0009), como faz o emissor nacional na DPS. Sem CPF, a coluna fica vazia;
  - empresa: o CNPJ e a razão social;
  - se o CPF do cadastro mudar depois da emissão, vale o do XML.
- **O nome da pessoa (paciente ou pagador) não vai.** Se o contador exigir, entra depois como opção por CNPJ na configuração fiscal (`fiscal.settings.manage`, auditada), desligada por padrão.

#### 5.2 `recebimentos.csv`: o dinheiro recebido dos clientes

| Tipo | Fonte | Data | Valor |
|---|---|---|---|
| Pagamento de venda | `sale_payments`, de todas as formas | o dia do pagamento | + |
| Devolução ao cliente | `sale_refunds` feitas | o dia em que foi feita, no fuso da unidade | − |
| Baixa de título a receber | linhas de baixa de títulos a receber que não nasceram no balcão: fatura de empresa, lançamento manual e saldo do sistema anterior | o dia da baixa | + |
| Estorno de baixa | as mesmas linhas, quando estornadas | o dia do estorno, no fuso da unidade | − |
| Receita extra do caixa | `cash_incomes` | o dia da sessão | + |

- **Colunas:** Data, Tipo, Unidade, Venda, Nota fiscal (a nota autorizada da venda), Forma, Adquirente, Parcelas, Origem do título, Categoria, Contraparte, CPF ou CNPJ da contraparte, Documento (o recibo, ou o documento do título), Descrição, Valor, Juros, Multa, Desconto e Situação.
- **Sem dupla contagem:** cartão, PIX e transferência do balcão aparecem uma vez, no pagamento da venda. A chegada do dinheiro ao banco (a baixa do recebível do adquirente ou a confirmação do PIX) está no livro-razão.
- **Situação do pagamento:**
  - "Válido";
  - "Corrigido", quando o pagamento foi trocado por outro, que tem a sua própria linha;
  - "Não recebido", quando o PIX ou a transferência não chegou (decisão 28). Nesse caso, o estorno está no razão.
- **A receita extra estornada no caixa** aparece como "Estornada".
- **A pessoa não aparece:** a contraparte só é preenchida para a empresa (razão social e CNPJ) e para o adquirente. A ligação com o tomador é o número da nota.

#### 5.3 `contas-a-pagar.csv`: as contas lançadas e pagas no mês

| Tipo | Fonte | Data | Valor |
|---|---|---|---|
| Lançamento | títulos a pagar emitidos no mês, de qualquer situação, inclusive os cancelados | a emissão | o valor do título |
| Pagamento | linhas de baixa de títulos a pagar | o dia da baixa | + (o que saiu) |
| Estorno de pagamento | as mesmas linhas, quando estornadas | o dia do estorno, no fuso da unidade | − |
| Despesa do caixa | `cash_expenses` | o dia da sessão | + |

- **Colunas:** Data, Tipo, Unidade, Contraparte, CPF ou CNPJ da contraparte, Documento, Descrição, Categoria, Origem, Emissão, Vencimento, Parcela, Valor, Juros, Multa, Desconto e Situação.
- **Fora daqui:** os títulos de devolução a pessoa (origem `refund`), que já estão nos recebimentos como devolução e trariam o nome da pessoa.
- **Contraparte:** o fornecedor e a empresa cliente saem com o CNPJ; o adquirente e a contraparte livre saem com o nome. Quando a contraparte é uma pessoa, a coluna fica vazia.
- **Descrição:** vai como foi digitada, porque o contador precisa dela para classificar.

#### 5.4 `livro-razao.csv` e `saldos-das-contas.csv`: o razão das contas do CNPJ

- **O razão:** todos os movimentos do mês das contas do CNPJ (banco, caixa, cofre e trânsito), pelo dia do movimento.
  - **Colunas:** Data, Conta, Tipo da conta, Banco, Agência, Número da conta, Unidade, Movimento, Valor com sinal, Venda e Id do lançamento.
  - O Id permite ao escritório não importar duas vezes.
  - O razão só recebe inclusões (ADR-0011): uma correção aparece como estorno, no dia em que foi feita.
- **Os saldos:** uma linha por conta, com Saldo anterior, Entradas, Saídas (sem sinal) e Saldo final.
  - O saldo final é o anterior, mais as entradas, menos as saídas.
  - Servem para a conferência com o extrato.
  - Os saldos de banco vão porque a exportação é só de rede (regra S11).

#### 5.5 Os XML

- **Quais:** os XML das notas autorizadas e canceladas do `notas-fiscais.csv`.
- **De onde:** lidos só do armazenamento cifrado (`nfse_xml_sealed`, decifrado na API). A exportação não consulta a Sefin: ela não fica dependendo da rede nem do certificado.
- **A nota sem XML guardado** fica "Não" na coluna XML no pacote e é contada no `LEIA-ME.txt`. São as simuladas e as do emissor nacional ainda não baixadas. O download pela tela da nota consulta a Sefin e guarda o XML, e a exportação seguinte o inclui.
- **A cancelada** vai com o XML autorizado, em `xml/canceladas/`. O XML do evento de cancelamento não é guardado hoje (fica para depois); o cancelamento e a data estão no CSV.

### 6. Quem exporta: a permissão nova `fiscal.export`

- **O que é:** do módulo `fiscal`, sensível (pede MFA) e só de rede (`networkOnly`).
- **Quem recebe:** pela regra dos papéis, o Administrador e o Financeiro. As redes que já existem a recebem pelo seed, como código novo, e o Financeiro já tem `fiscal.read`. O Gerente, o Auditor e os papéis sem MFA ficam sem ela.
- **Por que não reusar uma que já existe:**
  - `reports.export` é de unidade (o Gerente tem) e serve a relatórios só de agregados, sem pessoa (RL4). O pacote traz CPF, os XML com o nome do tomador e o razão do CNPJ inteiro;
  - `fiscal.read` é de unidade e serve a uma nota por vez. O pacote junta todas as unidades do CNPJ, inclusive os saldos de banco, que só a rede vê (S11);
  - `fiscal.settings.manage` é para configurar a emissão. Juntar as duas obrigaria a dar a configuração a quem só manda os dados ao contador.

### 7. Auditoria

- Cada exportação grava `fiscal.accounting_exported`, com a entidade `legal_entity` (o CNPJ).
- Os `changes` trazem, pela lista de campos permitidos da auditoria (`masking.ts`):
  - o mês e se ele estava em andamento (`month`, `partialMonth`);
  - as linhas de cada CSV (`rows.notes`, `receipts`, `payables`, `ledger` e `balances`);
  - os XML incluídos (`xmlFiles.authorized` e `cancelled`), as notas sem XML (`withoutXml`) e as notas do mês na fila ou rejeitadas (`pending`);
  - o tamanho e o SHA-256 do ZIP (`bytes`, `sha256`), para conferir o arquivo que o escritório recebeu.
- Nunca o conteúdo. A recusa de permissão é auditada pelo mecanismo de sempre (`access.denied`); a recusa pelo limite por hora não grava exportação.

### 8. Dados pessoais (LGPD)

- **CPF ou CNPJ do tomador:** vai no CSV e no XML. A base é o cumprimento de obrigação legal (art. 7º, II): a escrituração fiscal e contábil.
- **Nome de paciente e de pagador:** nunca vai nos CSV.
- **Cuidado no pacote:** a exportação pede MFA, é só de rede, é auditada e limitada por hora. Não fica em disco nem em cache. O nome do arquivo e a URL não trazem dado pessoal.
- **Texto livre dos lançamentos** (descrição da despesa e da receita extra): vai como foi digitado. É texto da empresa; a tela não deve sugerir que se escreva nele o nome de paciente.

## Consequências

- **Positivas:**
  - o contador recebe um pacote só por CNPJ e mês, com os lançamentos, os saldos e os XML;
  - nenhuma dependência nova, nenhuma tabela nova (só o domínio do contador de uso);
  - a mesma foto para todos os arquivos.
- **Negativas:**
  - a exportação é uma foto. Uma correção num mês já exportado só aparece se o mês for exportado de novo; cada exportação fica na auditoria com o SHA-256. O fechamento do mês (G14 do M06) é o que trava isso;
  - o pacote é montado na memória, daí o teto de 20.000 notas;
  - o layout é próprio. Um sistema de escritório com layout fixo pode pedir um conversor.
- **Fica para depois:**
  - a integração direta com o sistema do escritório;
  - o XML do evento de cancelamento;
  - a opção do nome do tomador pessoa, se o contador exigir;
  - o fechamento do mês.
