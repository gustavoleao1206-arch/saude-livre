# Catálogo de vacinas: ligar, acompanhar e voltar

Decisões no [ADR-0060](../../.ai/decisions/ADR-0060-catalogo-de-vacinas-ficha-busca-e-informacao-clinica.md). Testes em
[T-0097-testes.md](../../.ai/reports/T-0097-testes.md). A publicação depende de autorização do proprietário, com backup.

## O que muda na publicação

- **Uma migração**, `20261221090000_m04_catalogo_fichas`, só aditiva: uma coluna opcional em `vaccines` e quatro tabelas novas (nomes
  alternativos, fotos, bulas e fichas clínicas). Nenhum cadastro, preço, saldo ou histórico é alterado.
- **API:** rotas novas em `/api/v1/catalog/*`. As rotas antigas continuam iguais.
- **Web:** `/catalogo` continua com a tela anterior até a variável ser ligada.

## Ligar

1. Publique com `CATALOG_WORKSPACE_UNITS` vazia ou ausente. A equipe continua na tela de hoje.
2. No Coolify, preencha `CATALOG_WORKSPACE_UNITS` e reinicie o aplicativo:
   - um ou mais ids de unidade, separados por vírgulas, para começar por uma unidade; ou
   - `*` para todas.
3. Entre de novo e abra **Catálogo de vacinas e insumos**.

A variável só escolhe a tela. Ela não dá permissão a ninguém, e só o web a lê. No desenvolvimento, sem a variável, também vale a tela
anterior.

Quem só vende (Recepção e Caixa) passa a ver o catálogo no modo Atendimento quando a unidade está ligada. Antes, essas pessoas não tinham a
tela.

## Conferir depois de ligar

| O quê | Onde | Certo quando |
|---|---|---|
| Total de vacinas | Indicador "Vacinas cadastradas" | É o mesmo número da tela anterior |
| Saldo | Coluna "Disponível" de uma vacina | É igual ao de **Estoque e lotes** na mesma unidade |
| Preço | Coluna "Preço" de uma vacina | É igual ao de **Vendas → Preços e serviços** |
| Custo | Aba Estoque, com um login da Recepção | Não aparece |
| Apresentações | Indicador "Sem apresentação ativa" | Diz quantas não têm nenhuma e quantas têm todas desativadas |

## Acompanhar

- **Tempo:** `GET /api/v1/catalog/vaccines` e `/catalog/indicators`. No ensaio, com 600 vacinas e 1.200 apresentações, a metade das consultas
  ficou abaixo de 60 ms e a pior em 78 ms.
- **Falha parcial:** quando o estoque, os preços ou os envios não respondem, a tela diz qual faltou e não mostra zero no lugar. Aviso repetido
  é sinal de problema naquela parte.
- **Conflito:** "Este cadastro foi alterado por outra pessoa" aparece quando duas pessoas editam a mesma vacina. É esperado.

## Voltar ao catálogo anterior

- **Uma pessoa:** Opções do catálogo → **Usar o catálogo anterior**. Vale só naquele navegador, e o mesmo lugar traz o novo de volta.
- **Uma unidade ou todas:** tire o id da lista, ou deixe a variável vazia, e reinicie o aplicativo.

Voltar não desfaz nada. As duas telas gravam nos mesmos cadastros. O que só existe no catálogo novo (nomes alternativos, tipo, foto, bula e
fichas clínicas) continua guardado e reaparece quando ele for ligado outra vez. O teste T11 confere essa ida e volta.

Se o problema estiver na API, corrija para a frente. A migração não precisa ser desfeita: a versão anterior da API ignora a coluna e as tabelas
novas.

## Quem publica a ficha clínica

Publicar pede duas coisas: a permissão **Publicar a informação clínica** (`stock.clinical.publish`) e o registro profissional no cadastro da
pessoa.

1. Em **Gestão e administração → Papéis e permissões**, crie um papel da rede, por exemplo "Responsável técnico", com **consultar o estoque**
   e a permissão de publicar. O papel exige o segundo fator.
2. Dê o papel à pessoa e preencha o registro dela (CRM, COREN ou CRF) em **Usuários**.

**Ninguém cadastra o próprio registro**, nem o administrador: é a regra de usuários que já existia. Por isso o administrador da rede só publica
se outro administrador preencher o registro dele. O ensaio com a API real fez esse caminho de ponta a ponta.

O CRM não traz nenhum texto clínico. Enquanto não houver ficha publicada, a aba Clínica do Atendimento diz que a informação ainda não foi
cadastrada.
