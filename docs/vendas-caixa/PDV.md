# Vendas e Caixa (PDV): como ligar, conferir e voltar atrás (ADR-0063, T-0100)

## O que muda na rotina

**Recepção**

- "Vendas e Caixa (PDV)" junta tudo no mesmo lugar: balcão, venda, recebimento, recibo e o envio da pessoa à sala.
- Confirmar a venda não muda de módulo: o recebimento aparece ao lado, com o total, o que já entrou e o que falta.
- Sem caixa aberto, "Abrir caixa" é um painel por cima da venda. Fechou, a venda está no mesmo ponto.
- Pagamento em duas ou mais formas: cada parte entra com o seu recibo, e a tela já mostra o que falta.
- A dose de um pacote pago entra no atendimento sem cobrar outra vez ("Usar dose do pacote").
- "Encaminhar à sala" registra a chegada de cada pessoa. Com horário hoje, usa o horário; sem horário, entra como demanda espontânea.
- Se a internet cair no meio de um recebimento, a tela diz "Pagamento em conferência" e consulta a venda antes de deixar repetir.

**Financeiro**

- "Gestão de caixas" reúne a conferência das sessões, sangrias, suprimentos, estornos e diferenças. São as **mesmas** sessões do balcão.
- Quem opera o caixa continua sem ver o valor esperado (fechamento cego). Nenhuma permissão mudou.
- Contas, categorias, conciliação, contas a receber e a pagar ficam onde estavam.

**O que não muda:** preços, alçadas, regras de pacote, momento da baixa do estoque (na aplicação), NFS-e, RNDS, relatórios e livros. Não há
migração, e nenhum dado é copiado ou recalculado.

## Como ligar

A tela entra **desligada**. Ela liga por unidade, com a variável do web `SALES_PDV_UNITS` (no Coolify, sem segredo):

- os ids das unidades separados por vírgulas, para ligar só nelas;
- `*`, para todas;
- vazia ou ausente, para continuar com o balcão anterior.

**Só vale onde `SALES_DESK_UNITS` também está ligada** (o balcão atual). As telas novas de estoque (`STOCK_REDESIGN_UNITS`) e de preços
(`PRICES_REDESIGN_UNITS`) são independentes: o PDV funciona com elas ligadas ou desligadas.

### Ordem sugerida

1. Publicar com a variável vazia. Conferir que o menu continua com "Vendas" e que nada mudou.
2. Com o OK do proprietário, ligar em **uma** unidade (sugestão: a Serraria), num horário calmo e **sem caixa aberto em conferência**.
3. Fazer a conferência abaixo. Usar por alguns dias, com um fechamento de caixa por dia.
4. Só depois, com novo OK, ligar na outra unidade. Antes, ela precisa ter preços vigentes e caixa cadastrado.

### O que conferir depois de ligar (10 minutos, sem gravar)

1. O menu mostra **Vendas e Caixa (PDV)** em Comercial. Quem lê o Financeiro vê **Gestão de caixas** em Financeiro.
2. A fila do balcão tem os mesmos atendimentos e os mesmos números de antes.
3. Abrir uma venda com saldo em "Receber": total, recebido e saldo iguais aos da página antiga ("Detalhes, correção e cancelamento").
4. "Meu caixa" mostra a mesma sessão. "Aprovações" e "Relatórios" mostram os mesmos números.
5. No perfil da recepção: não aparecem o valor esperado do caixa nem as telas do Financeiro.
6. No celular: a fila, a venda e o recebimento cabem sem rolar para o lado.

### O primeiro atendimento de verdade

Fazer junto com a recepção: uma venda simples, em dinheiro, até "Na sala". Depois conferir em Gestão de caixas o ingresso, o troco e a sessão.

## Como voltar atrás

- **Uma pessoa, na hora:** "Visão clássica", no balcão. Vale para aquela aba do navegador; "Voltar ao novo balcão" desfaz.
- **A unidade inteira:** tirar o id dela de `SALES_PDV_UNITS` (ou esvaziar) e reiniciar o web.

As vendas, os recebimentos, os recibos, as sessões e as chegadas feitas no PDV continuam lá: as duas telas leem e gravam os mesmos registros.
O ensaio está no parecer (`.ai/reports/T-0100-review.md`, seção 6). Um rascunho aberto no PDV abre no editor anterior.

**Voltar atrás quando:** um valor do PDV não bater com a página antiga; um recebimento aparecer duas vezes; ou alguém perder um acesso que tinha.

## Limites conhecidos

- **Pix, cartão e transferência são registrados à mão**, com o identificador do comprovante. O sistema não conversa com banco nem com a
  maquininha: quem recebe confere no aparelho.
- **Nota fiscal:** o PDV mostra a situação e leva à tela da nota. A emissão da Serraria depende da adesão da prefeitura ao emissor nacional (E0037).
- **Domingo e feriado** a agenda fecha: "Encaminhar" é recusado com o motivo, e a venda não muda.
- **Pacote comprado na outra unidade:** o sistema não mostra se está pago, então a tela pede para conferir com a unidade da venda e não oferece usar
  sem cobrar. O caminho pela agenda continua como antes.
- **O papel Caixa** (sem agenda) vende e recebe, e a tela avisa que a chegada é registrada pela recepção.

## Capturas

`capturas/antes-*.png` mostram o balcão anterior e `capturas/depois-*.png`, o PDV, com os mesmos dados fictícios. Nenhum nome, valor ou CNPJ é
real.
