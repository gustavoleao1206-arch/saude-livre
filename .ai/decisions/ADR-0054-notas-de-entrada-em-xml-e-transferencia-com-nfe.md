# ADR-0054 — Notas de entrada em XML e transferência Matriz → Filial com NF-e

- **Data:** 18/12/2026
- **Situação:** aceito
- **Contexto:** Lucro Real, etapa 3 (ADR-0052). O proprietário validou a etapa 2 e autorizou a construção da etapa 3 em
  18/12/2026.
- **Contratos:** 0.68.0 (parte 3.1) e 0.69.0 (catálogo fiscal, parte 3.2)

## 1. A etapa 3 sai em três partes

Cada parte é construída, testada e publicada sozinha.

| Parte | O que entrega |
|---|---|
| **3.1** | XML da NF-e guardado cifrado, impostos por item e transferência Matriz → Filial com a nota conferida |
| **3.2** | Catálogo fiscal (NCM, CEST, classificação, dados do fornecedor) e insumos no estoque |
| **3.3** | Crédito sugerido por vigência e nota recebida que vira conta a pagar a conferir |

As seções 2 a 8 decidem a 3.1. A 3.2 começa na seção 9. A 3.3 ganha a própria seção quando começar.

## 2. O XML passa a ser lido no servidor

- A tela continua lendo o XML no navegador para preencher o formulário. Ao escolher o arquivo, ela também o envia à API, que
  lê de novo e guarda. **O que vale para imposto e para conferência é a leitura da API.**
- `POST /fiscal/nfe-documents?unitId=` recebe o arquivo (até 2 MB). Quem recebe mercadoria, envia transferência ou cuida das
  notas pode enviar.
- O arquivo fica cifrado (AES-256-GCM, preso à rede, ao CNPJ e à linha), como o XML do Ambiente Nacional (ADR-0050). Os campos
  fiscais ficam em colunas: o cabeçalho em `nfe_documents` e cada item em `nfe_document_items`.
- As duas tabelas **só recebem inclusão**. Enviar o mesmo arquivo de novo não duplica. O mesmo XML salvo por outro programa,
  com espaços diferentes e o mesmo conteúdo fiscal, também conta como a mesma nota. Outro conteúdo com a mesma chave é
  recusado.
- A API recusa: arquivo que não é NF-e modelo 55, chave com dígito errado, chave que não bate com emitente, número e série,
  nota sem CNPJ da rede no destinatário, nota de homologação e nota sem o protocolo de autorização.
- **Impostos por item:** ICMS, ICMS-ST, IPI, PIS, COFINS, IBS e CBS, com situação tributária, base, alíquota e valor, além do
  código de classificação tributária. Campo ausente na nota fica vazio, nunca zero.
- **Não verificado:** a assinatura digital e a situação atual da nota na SEFAZ. O sistema confere o protocolo que vem no
  arquivo, não consulta a SEFAZ.

## 3. Tela Notas de entrada (XML)

- `/fiscal/entradas`, no grupo Fiscal, com `fiscal.read`. O Gerente vê as notas do CNPJ da unidade dele.
- Cada nota é de **compra** ou de **transferência**. A situação é calculada, não gravada: compra com ou sem recebimento no
  estoque; transferência com ou sem envio.
- Aba **Pendências:** recebimentos sem XML e notas de transferência a ajustar.
- O recebimento sem XML continua aceito (chave digitada, PDF ou foto). Documento fiscal obrigatório só no fechamento do mês
  (ADR-0052).

## 4. Transferência entre estabelecimentos da mesma empresa

"Mesma empresa" é a mesma raiz de CNPJ (oito primeiras posições). Vale nos dois sentidos.

- **Sem a nota, não sai.** O XML é obrigatório, e não só a chave. A API confere: emitente é a origem, destinatário é o
  destino, CFOP de transferência, e cada lote com a mesma quantidade de doses do envio.
- **CFOP aceitos:** 5.152 ou 5.409 no mesmo estado; 6.152 ou 6.409 entre estados. O final 409 é o da mercadoria com
  substituição tributária. O plano citava só o 5.152; a escolha entre os dois é de quem emite.
- **Quantidade:** caixa e frasco viram doses pelo cadastro da apresentação. Unidade desconhecida ("UN") passa quando bate como
  dose, frasco ou caixa. A nota sem lote é conferida pelo GTIN; sem lote e sem GTIN, é recusada.
- **Sem cobrança entre Matriz e Filial.** A chave de rede do ADR-0030 deixa de ser exigida e nenhuma linha de acerto é lançada,
  nem na transferência nem na dose aplicada. Entre empresas diferentes, nada muda.
- **Dose vendida num CNPJ e aplicada em outro** continua dependendo da chave de rede, inclusive entre Matriz e Filial. Qual
  CNPJ emite a NFS-e é assunto da etapa 4.
- **Conferência cega:** enquanto a transferência viaja, quem vai contar não vê itens, valores nem o XML da nota. A nota
  guardada antes do envio aparece para quem tem `fiscal.read` no destino; ela fica cega quando o envio sai.
- **Custo:** já resolvido na etapa 2. A Filial recebe pelo custo que saiu da Matriz.

## 5. Nota que precisa de ajuste

Cancelar o envio, devolver à origem ou perder doses no caminho deixa a nota diferente do que aconteceu. O sistema abre uma
**pendência fiscal** na transferência, com a quantidade de doses.

- Quem tem `fiscal.write` na origem ou no destino encerra, dizendo como a nota foi ajustada: cancelada, nota de retorno, nota de
  baixa por perda ou outro ajuste. A chave da nota nova é pedida no retorno e na baixa.
- Usar a mesma nota em outro envio, depois de um cancelamento, encerra a pendência sozinha. A nota já ajustada (cancelada,
  devolvida ou baixada) não serve para outro envio.
- "Encontrada no destino" não abre pendência: a nota continua certa.

## 6. Compra lançada na Filial

- Quando a empresa tem Matriz ativa na rede, o recebimento de compra na Filial mostra um aviso e exige o motivo.
- Nota emitida por um CNPJ da própria rede não entra como compra: a tela manda receber em Transferências.

## 7. Quem emite a NF-e de transferência

O CRM só emite NFS-e. Nesta parte, a NF-e é emitida **fora** (ERP, emissor gratuito ou contador) e o XML é enviado ao CRM.
Emitir NF-e pelo CRM é módulo novo: pede decisão do proprietário, credenciamento na SEFAZ de Alagoas e homologação.

## 8. A confirmar com o contador (não trava)

- CFOP e ICMS da transferência interna em Alagoas.
- O documento de ajuste em cada caso da seção 5.

## 9. Parte 3.2: duas entregas

1. **Catálogo fiscal** (seção 10): campos novos em cadastros que já existem.
2. **Insumos no estoque:** cadastro e movimentação próprios. Ganham a própria seção quando começarem.

## 10. Catálogo fiscal

- **Apresentação da vacina:** NCM (8 dígitos), CEST (7) e classificação da CBS e do IBS (`cClassTrib`, 6). **Fornecedor:** UF,
  inscrição estadual e regime tributário (o `CRT` da nota).
- **Nada é obrigatório.** O cadastro sem NCM mostra o aviso "Falta o NCM" e continua funcionando. Os campos não travam depois
  do primeiro uso, porque a classificação muda com a lei.
- **A última nota sugere, a pessoa decide.** Ao alterar o cadastro, a tela mostra o que a nota mais recente traz e um botão
  que preenche o formulário. Nada é gravado sem salvar, e o que a nota não informa fica como está. Na vacina, vale a nota com
  o mesmo GTIN ou o item ligado a um recebimento dela. No fornecedor, a última nota do CNPJ.
- **O CRM não traz a tabela oficial de NCM nem deduz classificação.** Ele confere só o número de dígitos.
- O histórico não muda: cada item de nota guarda o NCM e os impostos com que chegou (seção 2).
- As mudanças ficam na auditoria. Ver a sugestão pede a permissão de gerir o cadastro.
