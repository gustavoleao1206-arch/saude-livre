# Lista de Pacientes nova: como ligar, conferir e voltar atrás (ADR-0073, T-0110)

## O que muda na rotina

- **A lista começa logo.** Numa tela de 1073 × 818 com o menu aberto, cabem 7 pacientes inteiros. Antes cabiam 2.
- **A busca fica na própria lista**, sem trocar de aba: nome, CPF, telefone ou responsável. Ela procura sozinha depois de uma pequena pausa; Enter procura na hora.
- **Buscar pela mãe traz os filhos**, e cada um diz por quem veio: "Encontrado pelo responsável: … (mãe)".
- **Unidade do cadastro, Situação e Inicial** valem junto com a busca. "Limpar filtros" volta ao começo.
- **As pendências aparecem por escrito.** Com duas ou mais, o toque em "2 pendências" mostra quais, sem sair da lista.
- **Voltar da ficha** devolve a mesma busca, a mesma página e o mesmo paciente. O item "Pacientes" do menu recomeça a lista.
- **Os três pontos no fim da linha** abrem a ficha, alteram ou inativam o cadastro.
- **"Busca avançada"** é a busca de antes, com documento estrangeiro e data de nascimento.

**O que não muda:** os cadastros, a ficha, os responsáveis, as permissões e as buscas da agenda, das vendas e do topo da tela.

**Quem não tem a lista completa** (por padrão, todos menos o Administrador da rede) vê os últimos cadastros que abriu e recebe até 50 pessoas por busca, como já era.

## Antes de publicar

Não há migração: o banco não muda. Publicar com a variável vazia. Nada muda para a recepção.

## Como ligar

A tela entra **desligada**. Ela liga por unidade, com a variável do web `PATIENTS_LIST_REDESIGN_UNITS` (no Coolify, sem segredo):

- os ids das unidades separados por vírgulas, para ligar só nelas;
- `*`, para todas;
- vazia ou ausente, para continuar com a tela anterior.

Não confundir com `PATIENTS_REDESIGN_UNITS`, da ficha nova e do termo, que já está ligada.

Sugestão: ligar em uma unidade com o OK do proprietário, usar por alguns dias e, com novo OK, ligar na outra.

## O que conferir (5 minutos, sem gravar)

1. Pacientes abre na lista, com o total ao lado do título. O total é o mesmo da tela anterior.
2. Escrever parte de um nome, sem acento: a lista e o número acompanham.
3. Escrever o nome de uma mãe: os filhos aparecem, com o vínculo e o nascimento de cada um.
4. Trocar a unidade, a situação e a inicial, uma de cada vez. "Limpar filtros" volta ao começo.
5. Ir à segunda página, abrir uma ficha e voltar: a mesma página, no mesmo paciente.
6. No celular: a busca no alto, "Filtros" ao lado e nada passando da borda.

## Como voltar atrás

Tirar o id da unidade de `PATIENTS_LIST_REDESIGN_UNITS` (ou esvaziar) e reiniciar o web. A tela anterior volta com os mesmos dados. Nada foi gravado de forma diferente.

**Voltar atrás quando:** um paciente que existe não aparecer; a contagem não bater com a tela anterior; ou alguém ver um cadastro que não deveria.

## Limites conhecidos

- **Limite de buscas:** cada busca conta no limite por hora de cada pessoa (300, ajustável em Configurações). Como a tela procura enquanto se digita, ele é gasto mais
  depressa. Se o aviso de limite aparecer na recepção, aumentar o número.
- **Número pela metade:** com 10, 12 ou 13 algarismos, a tela espera um pouco mais, porque pode ser um CPF incompleto. Enter procura na hora.
- **Recarregar a página (F5)** mantém os filtros e perde o texto da busca. É de propósito: nome e CPF não ficam guardados no navegador.
- **"Não informado" nas pendências:** cadastro inativo de menor, em que o sistema não confere o responsável legal.

## Capturas

As imagens em `capturas/` usam dados fictícios. Nenhuma pessoa, telefone ou CPF é real.

| Imagem | O que mostra |
|---|---|
| `antes-lista-1073`, `-1366`, `-390` | a tela anterior nos três tamanhos |
| `antes-buscar-1073` | a aba "Buscar" da tela anterior |
| `depois-lista-1073`, `-1366`, `-390` | a lista nova nos três tamanhos |
| `depois-busca-1073`, `-1366`, `-390` | a busca pela mãe, com os filhos |
| `depois-sem-resultado-1073`, `-1366`, `-390` | busca sem ninguém: os filtros usados e "Limpar filtros" |
| `depois-rolagem-1073` | o cabeçalho da tabela fixo na rolagem |
| `depois-inicial-1366`, `depois-menu-1366` | as letras abertas e o menu do fim da linha |
| `depois-filtros-390` | o painel de filtros no celular |
| `depois-falha-1280` | falha de rede, com "Tentar novamente" |
| `depois-busca-avancada-1280` | a busca avançada |
