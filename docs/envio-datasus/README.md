# Envio ao DATASUS (RNDS)

A equipe registra a aplicação uma vez. O sistema confere os dados, envia à RNDS, guarda a confirmação e só chama alguém quando há algo a resolver.
**Entregue desligado:** a tela e o envio têm chaves separadas.

## Corrigir uma dose que já foi enviada

Corrija na Central de Vacinação (Histórico › Ver registro › Mais › Corrigir registro). A janela diz, antes de gravar, o que acontece na RNDS.

| A dose está | Ao corrigir |
|---|---|
| Ainda não enviada, ou recusada | Só o registro certo é enviado |
| Confirmada pela RNDS | A correção vai como retificação oficial do mesmo registro. Nada é excluído, e a dose não aparece em dobro |
| Em envio ou em conferência | A correção espera a resposta e segue sozinha |
| Já retificada uma vez | A RNDS não aceita outra. A tela do envio pede a decisão de uma pessoa |
| Registrada por outro sistema, ou de antes do início do envio | Nada sai. A tela do envio pede a decisão de uma pessoa |

Mudou só a hora, no mesmo dia? Nada é enviado: o registro oficial guarda apenas a data.

## Prazo no sino

O sino avisa quando há registros **perto do prazo** ou **fora do prazo**, por unidade, só com a contagem. O aviso abre a lista já filtrada e vale também com a
fila parada. Com o envio desligado, não há aviso. O Administrador liga e desliga cada um em Avisos › Configurar rotinas.

## Documentos

| Documento | Para quem |
|---|---|
| [ATIVACAO.md](ATIVACAO.md) | Ligar, conferir e voltar atrás |
| [MATRIZ.md](MATRIZ.md) | A tela da matriz: ligar, conferir, voltar e o que falta para enviar |
| [ROTEIRO-GESTOR.md](ROTEIRO-GESTOR.md) | Credenciamento no portal do DATASUS |
| [ROTEIRO-INTEGRADOR.md](ROTEIRO-INTEGRADOR.md) | Homologação e evidências |
| [PENDENCIAS.md](PENDENCIAS.md) | O que falta por unidade e as decisões |
| [MAPA-DE-CAMPOS.md](MAPA-DE-CAMPOS.md) | Do cadastro ao documento oficial |
| [TABELAS.md](TABELAS.md) | Versões das tabelas e a conferência a cada 15 dias |
| [FONTES.md](FONTES.md) | O que foi lido e o que não abriu |

Decisões técnicas: `.ai/decisions/ADR-0066-envio-ao-datasus-rnds.md`; para a correção de dose e o aviso de prazo,
`.ai/decisions/ADR-0072-correcao-de-dose-como-retificacao-oficial.md`; para a tela da matriz, `.ai/decisions/ADR-0075-envio-ao-datasus-na-matriz.md`. As imagens em `capturas/` usam só dados fictícios.
