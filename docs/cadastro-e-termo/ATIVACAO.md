# Cadastro novo e Termo do Pacote: como ligar, conferir e voltar atrás (ADR-0065, T-0102)

## O que muda na rotina

**Cadastro e edição de pacientes**

- Uma tela só, com o resumo ao lado. "Vincular responsável" fica logo depois da identificação, e "Salvar" acompanha a rolagem.
- Vincular começa pela busca. Se a pessoa não existe, "Cadastrar aqui" aproveita o que já foi digitado.
- Os papéis "Responsável legal" e "Responsável financeiro" são sempre escolhidos por quem cadastra. "A mesma pessoa exerce os dois papéis" marca
  os dois de uma vez.
- "Ver pacotes e termos" leva da ficha aos orçamentos e vendas de pacote daquela pessoa.

**Orçamento, venda e termo**

- Em cada pacote: quem contrata, quem representa, quem paga e quem assume a dívida. Com um responsável só no cadastro, é um clique.
- "Apenas fará o pagamento" e "Assumirá a dívida e assinará o termo" são escolhas diferentes. Pagar não faz de ninguém devedor.
- O termo sai preenchido. Quando falta algo, a tela diz exatamente o quê, abre só aquele cadastro e volta ao mesmo termo.

**Vale mesmo com a tela desligada:** no celular, o toque no fim da tela da venda deixava de funcionar às vezes, porque a barra do total reaparecia
embaixo do dedo. Agora ela volta depois do toque.

**O que não muda:** preços, descontos, recebimento, estoque, agenda, aplicações, notas e a consulta do CPF e do CEP. O cadastro feito pela agenda
continua com o formulário de antes. Salvar a ficha não vende, não cobra e não envia mensagem.

## Antes de publicar

1. **Backup.** Esta publicação tem migração (`20261222190000_m09_contratacao_e_termo`, quatro tabelas novas). O proprietário faz o backup do banco
   no Coolify antes, como nas publicações anteriores.
2. Publicar com a variável vazia. Nada muda para a recepção.

## Como ligar

A tela entra **desligada**. Ela liga por unidade, com a variável do web `PATIENTS_REDESIGN_UNITS` (no Coolify, sem segredo):

- os ids das unidades separados por vírgulas, para ligar só nelas;
- `*`, para todas;
- vazia ou ausente, para continuar com as telas anteriores.

`SIGNATURE_PROVIDER`, da API, fica **sem valor** em produção: não há provedor de assinatura contratado, e o termo é impresso. O valor `simulated` é
só dos testes, e a API em produção não sobe com ele.

### Ordem sugerida

1. Com o OK do proprietário, ligar em **uma** unidade (sugestão: a Serraria).
2. Em **Pacotes › Termo**, o administrador escolhe quem representa a clínica em cada unidade e o contato que sai no termo.
3. **Só depois da aprovação do jurídico:** "Novo rascunho", "Usar o modelo oficial", salvar, e então "Publicar versão". Salvar o rascunho não
   publica: na janela, marque a conferência e confirme. Até lá, vale o termo publicado hoje. O texto novo
   vale para as vendas criadas depois; as anteriores continuam com o texto que tinham.
4. Usar por alguns dias e, com novo OK, ligar na outra unidade.

### O que conferir depois de ligar (10 minutos, sem gravar)

1. Pacientes › Novo cadastro: abre a ficha nova, com "Vincular responsável" à vista. Sair sem salvar.
2. Editar uma criança já cadastrada: os vínculos dela aparecem iguais, com os mesmos papéis.
3. "Ver pacotes e termos" na ficha: só os pacotes daquela pessoa.
4. Uma venda de pacote já existente: "Contratação e termo" mostra os dados e as pendências. Venda antiga aparece com "Falta escolher quem
   contrata": é o esperado, porque o sistema não adivinha.
5. Agendamentos: o cadastro de pessoa continua como antes.
6. No celular: cadastro e "Vincular responsável" sem rolar para o lado.

## Como voltar atrás

Tirar o id da unidade de `PATIENTS_REDESIGN_UNITS` (ou esvaziar) e reiniciar o web. Pacientes, vínculos, vendas e escolhas continuam no banco.

**O que acontece com um termo preparado na tela nova:**

| Situação do termo | Com a variável desligada |
|---|---|
| Só com as escolhas (não enviado) | As escolhas ficam guardadas e reaparecem quando religar. A venda continua normal nas telas anteriores |
| Enviado ou assinado | "Imprimir termo", no endereço de sempre, abre o documento guardado, igual ao original |
| Venda com o texto oficial (tem o campo da razão social) | O mesmo endereço abre a tela nova, porque a página anterior não preenche campos |

**Voltar atrás quando:** um vínculo aparecer diferente do que era; o nome errado sair num termo; ou alguém perder um acesso que tinha.

### Desfazer a migração

Só é preciso se a versão inteira for retirada. As quatro tabelas são novas, e a versão anterior do sistema funciona com elas no lugar. Para
apagá-las, com backup feito e a versão anterior no ar, como `sl_owner`:

```sql
BEGIN;
DROP TABLE package_term_signers, package_term_documents, package_term_settings, package_contracts;
DROP FUNCTION package_term_signers_guard(), package_term_documents_guard(), package_contracts_guard();
DELETE FROM _prisma_migrations WHERE migration_name = '20261222190000_m09_contratacao_e_termo';
COMMIT;
```

**Isso apaga as escolhas e os termos enviados.** O ensaio, com a contagem de todas as tabelas antes e depois, está no parecer.

## Limites conhecidos

- **Impressão:** o termo com o CPF completo gasta a mesma cota do "Mostrar completo". Quem imprime muitos termos na mesma hora recebe um aviso para
  esperar.
- **Venda com saldo em aberto:** o termo sai só como prévia até a quitação.
- **Doses canceladas:** o termo continua mostrando o que foi contratado e avisa do cancelamento. Cancelar a venda cancela o convite que esperava
  assinatura.
- **Assinatura eletrônica:** não há provedor. "Enviar para assinatura" fica indisponível em produção, e "Imprimir" funciona.
- **Pacote sem prazo:** o texto oficial exige data final. O termo mostra a pendência e sai só como prévia.
- **Vencimentos futuros:** a venda guarda pagamentos já registrados. "Primeiro vencimento" e "Demais vencimentos" não existem no sistema.
- **Marca da vacina:** o pacote não guarda marca.
- **Pagador:** é um só para a venda inteira. Para pagadores diferentes por pacote, fazer uma venda para cada um.

## Capturas

As imagens em `capturas/` usam dados fictícios. Nenhuma pessoa, valor, telefone, CPF ou CNPJ é real.

| Imagem | O que mostra |
|---|---|
| `ficha-nova-*`, `ficha-preenchida-*` | cadastro novo no computador e no celular, vazio e com a mãe vinculada |
| `painel-novo-1366`, `painel-cadastrar-1366` | "Vincular responsável": a busca primeiro, e "Cadastrar aqui" |
| `ficha-edicao-*` | edição no computador, no tablet e no tema escuro |
| `venda-contratacao-*` | a contratação dentro do pacote, na venda |
| `termo-orcamento-1366` | a prévia inteira do termo, a partir do orçamento |
| `termo-pagador-1440`, `termo-assume-divida-1440` | a avó só paga, ou assume a dívida |
| `termo-pendencia-1440`, `ficha-volta-ao-termo-1440` | o que falta, e a correção que volta ao mesmo termo |
