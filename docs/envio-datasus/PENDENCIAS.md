# Envio ao DATASUS: pendências e decisões

Situação em 23/12/2026. Nada foi transmitido, nem à homologação. O item que travava o envio no código (a correção de uma dose já aceita usar a substituição
oficial) foi construído: ADR-0072.

## 1. Por unidade

Os números de CNES, CNPJ e CNS não ficam neste repositório, que é público. Estão no cadastro do sistema.

| | Ponta Verde | Serraria |
|---|---|---|
| CNES ativo e no nome da empresa certa | Conferir | Conferir |
| Certificado A1 no sistema | A tela de configuração mostra se há e quando vence | O mesmo |
| Aplicadores com CNS e vínculo no CNES | Conferir um a um | O mesmo |
| Credencial de homologação | Não pedida | Não pedida |
| Homologação | Não iniciada | Não iniciada |
| Credencial de produção | Não pedida | Não pedida |
| Sistema anterior | Também envia doses à RNDS. Precisa parar antes de ligar | Conferir se envia |
| Tela nova | Desligada | Ligada em 23/12/2026 (o envio continua desligado) |

## 2. Decisões do proprietário

| # | Pergunta | Recomendação |
|---|---|---|
| 1 | Quem desliga o envio do sistema anterior, e quando? | O proprietário, por escrito, com data e hora por unidade, no mesmo dia em que o CRM for ligado. É o maior risco de dose dupla |
| 2 | Qual unidade começa? | A que tiver primeiro o CNES no nome da CCA e a credencial aprovada. Três dias úteis de acompanhamento antes da outra |
| 3 | Uma credencial por CNPJ ou uma com filial como "filho"? | Uma por CNPJ: cada unidade já tem o próprio certificado, e um problema numa não para a outra |
| 4 | Usar o mesmo certificado A1 das notas fiscais? | Sim. É o e-CNPJ da unidade, que o manual aceita, e já está guardado com segurança |
| 5 | Quem pode retificar e excluir uma dose da RNDS? | Só quem já pode estornar aplicação. É o que foi feito |
| 6 | Quando ligar a tela nova? | Logo depois da publicação, na Serraria primeiro, como as outras. Ela já ajuda a acertar cadastros antes do envio |

## 3. Decisões do responsável técnico

A tabela oficial não tem um código igual ao do CRM nestes casos. A dose fica pendente até a resposta; o sistema não escolhe.

| # | Caso | Recomendação |
|---|---|---|
| 1 | Influenza lançada como "Dose anual" | Enviar como 9 ("Única"), a única dose que o PNI admite para adulto nessas vacinas. Confirmar também a 1ª e a 2ª dose da criança |
| 2 | Anticorpo monoclonal (nirsevimabe e clesrovimabe) | 59 ou 60, conforme a apresentação. Precisa de uma opção própria no registro da aplicação |
| 3 | "Reforço" quando o PNI admite 6 e 38 (MenACWY) | 38, de nome igual. É o que foi feito; confirmar |
| 4 | Vacinas cadastradas com os códigos 68, 73 ou 92, hoje inativos | Trocar no catálogo pelo código ativo da apresentação que está em uso |
| 5 | Prazo de 24 horas ou de 15 dias | 24 horas: as duas salas têm internet. Uma queda passageira não muda a sala de categoria |

## 4. Perguntas ao DATASUS

Estão no `ROTEIRO-INTEGRADOR.md`, passo 3. A principal: o profissional pode ser identificado pelo CPF? Até a resposta, o CRM usa o CNS.

## 5. Limites conhecidos

- Aplicações anteriores a 28/11/2026 não têm registro de envio e não aparecem na tela. São histórico: a RNDS as recebeu, se recebeu, por outra via.
- O sistema não sabe se uma dose já está na RNDS por outra via antes de tentar. A proteção é a data de início e a marca "Já foram registradas".
- A RNDS aceita uma substituição por documento. Da segunda correção em diante, a tela do envio pede uma decisão: manter o que está na RNDS ou excluir, com causa
  oficial. O caminho definitivo depende de orientação do DATASUS.
- A marcação em lote aceita a dose anterior ao início do envio, corrigida ou não. São olhadas uma a uma a que já tinha sido marcada como registrada por outra via e foi
  corrigida depois (o outro sistema ficou com o dado errado) e a que ganhou, na correção, uma data depois do início.
- A conferência local usa um recorte dos perfis. O validador oficial em Java é etapa da homologação.
- A dose aparece na carteira do cidadão pela própria RNDS. O CRM confirma o registro, não a exibição no aplicativo.
