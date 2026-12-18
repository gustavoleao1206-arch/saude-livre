# ADR-0052 — Lucro Real: etapas, menu novo, acessos e estoque em uma data

- **Situação:** aceita (18/12/2026). Etapas 0 e 1 autorizadas; da etapa 2 em diante, uma de cada vez, com a palavra do
  proprietário.
- **Pedido do proprietário (18/12/2026):** reorganizar o sistema para o Lucro Real. Ele aprovou o plano (dez etapas, de 0
  a 9) com três recomendações e dois ajustes.
- **Publicação:** cada etapa só vai ao ar com o backup e o OK do proprietário.

## 1. O que foi aprovado

1. **O Gerente vê o Financeiro e o Fiscal só da unidade dele, e não vê o Contábil.** As permissões do Contábil nascem só
   de rede e com MFA.
2. **O CRM prepara os dados e o contador transmite** (ECD, ECF e EFD-Contribuições). O sistema não envia nada ao SPED.
3. **O vínculo do lançamento com o documento fiscal só é obrigatório no fechamento do mês.** No dia a dia, a falta é uma
   pendência, não uma trava.
4. Ajuste: o defeito da nota substituta depois da devolução parcial ganha um teste automático.
5. Ajuste: o relatório da etapa 0 sai em Excel e CSV, separado por NCM e CST da compra, para o contador conferir o
   crédito presumido do art. 381 da LC 214/2025 antes da virada do ano.

## 2. As etapas

| Etapa | Entrega | Situação |
|---|---|---|
| 0 | Estoque em uma data, com Excel e CSV por NCM e CST | Pronta (contratos 0.64.0) |
| 1 | Menu em oito grupos, Frente de caixa separada de Vendas, acessos do Gerente e nota substituta | Autorizada |
| 2 | Custo unitário congelado na aplicação e competência dos pacotes | Espera o proprietário |
| 3 a 9 | Compras e créditos, despesas, plano de contas e lançamentos, regras fiscais, apurações, fechamento e exportações | Esperam o proprietário |

## 3. Etapa 0: estoque em uma data

Relatório `stock-position` (`/relatorios/estoque-em-uma-data`), no catálogo do M12 (ADR-0021). Só leitura, sem migração.

- **A data é uma só** e vale o fim do dia no fuso de cada unidade. Data futura é recusada.
- **Dois razões:** soma o do estoque e o do cadastro pendente da implantação (ADR-0045). Sem o segundo, uma unidade
  recém-implantada sairia com zero.
- **Custo e notas na data:** a média das notas recebidas até o fim do dia e não estornadas até ele, do CNPJ da unidade;
  se a dose veio de outro CNPJ, as notas de lá. Sem nota, o custo do saldo inicial. O que acontece depois não muda a
  posição.
- **Avisos no próprio relatório:** doses em cadastro pendente, vencidas, em trânsito e lotes sem custo.

### 3.1 A planilha para o contador

- **O CRM ainda não guarda o CST da compra.** O leitor do XML mostrava os impostos e os descartava. Guardar o CST é da
  etapa de compras. Até lá, a pessoa escolhe os XMLs na tela, e o navegador lê o NCM e o CST do PIS e da COFINS. **Os XMLs
  não são enviados ao servidor.**
- **Como o lote acha a nota:** pela chave de acesso que o recebimento guardou; sem chave (saldo inicial), pelo número do
  lote e a validade. Nota emitida depois da data não conta. Sem achar, o CST fica em branco e a planilha diz o motivo.
  Nada é deduzido pelo nome do produto.
- **A simulação de 9,25%** só aparece onde a lei não exclui a compra pelo texto (art. 381, § 1º, II: alíquota zero,
  isenção, suspensão ou sem incidência). É um cálculo para o contador validar, não um crédito apurado.
- **O CST é o da nota do fornecedor** (saída dele). O CST de entrada da empresa é o contador quem define.
- **Excel sem biblioteca nova:** `src/lib/files/xlsx.ts` monta o arquivo. NCM, CST e chave saem como texto.
- **Auditoria:** `GET /reports/:code/spreadsheet` exige `reports.export` (MFA), grava `report.exported` com o formato
  `spreadsheet` e conta no limite de 30 por hora.

## 4. O que fica com o contador

O direito ao crédito presumido, o valor do estoque que serve de base, o CST de entrada, o tratamento da compra monofásica
com alíquota zero na revenda e a transmissão das obrigações.
