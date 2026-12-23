# Envio ao DATASUS: a tela da matriz

Vale só na unidade matriz. A filial continua com a tela dela, sem nenhuma mudança. **Ligar esta tela não liga nenhum envio** (ADR-0075).

## Ligar

Depende do OK do proprietário, depois de publicada.

1. No Coolify, `OFFICIAL_RECORDS_MATRIX_UNITS` com o id da unidade matriz.
2. Reiniciar.

Sem backup e sem migração. Se o id da filial entrar por engano, nada muda nela: o sistema confere o CNPJ.

## Conferir, no login do proprietário, sem gravar

1. Na matriz, abrir **Envio ao DATASUS**. O alto diz "Matriz responsável pelo envio". A situação deve ser **"Envio oficial ainda não liberado"**, porque o envio está desligado.
2. Clicar em **Ver pendências da matriz**. O que a equipe resolve aparece separado do que depende de liberação.
3. Clicar num dos quatro totais: a lista filtra. Clicar de novo: volta.
4. Abrir **Configuração da matriz**. Só a matriz aparece.
5. Trocar para a filial e abrir **Envio ao DATASUS**: a tela é a de antes. Antes de trocar, confirmar que ninguém está lançando nada, porque a troca vale para o login inteiro.

## Voltar atrás

- **Uma pessoa, na hora:** "Usar a tela anterior dos envios", no fim da página. Vale até fechar a aba.
- **Todos:** apagar o valor de `OFFICIAL_RECORDS_MATRIX_UNITS` e reiniciar. Nenhum dado muda.

## O que esta entrega faz e o que ainda falta para enviar

| Pronto nesta entrega (tela) | Falta para o envio funcionar (não é tela) |
|---|---|
| Situação do envio, com o motivo do bloqueio | Credencial da RNDS aprovada pelo DATASUS para cada unidade |
| Diagnóstico separado por quem resolve | Certificado A1 de cada CNPJ no cofre do sistema |
| Fila com filtros, painel e histórico | Códigos oficiais das vacinas em estoque, no Catálogo |
| Configuração só da matriz | CNES das unidades e CNS de quem aplica |
| Aviso de dados desatualizados | Homologação oficial (`ROTEIRO-INTEGRADOR.md`) |
| | O sistema anterior parar de enviar, com data combinada |
| | Liberar o envio no servidor (`ATIVACAO.md`, seção 4), com o OK do proprietário |

**O envio continua sendo por unidade.** Cada dose sai com o CNES, a credencial e o certificado de quem aplicou. A matriz acompanha a operação; não envia no lugar da filial.
Se a ideia for uma credencial única para as duas, é outra decisão: depende do DATASUS e do responsável técnico, e pede mudança no sistema.

## Imagens

Dados fictícios, em `capturas/`: `matriz-bloqueada-1440.png`, `matriz-fila-1440.png` e `matriz-diagnostico-390.png`.
