# Revisão da T-0020 (Claude): logotipo oficial nas telas

**Parecer: aprovada (21/11/2026).** Mesclada no `develop`.

O proprietário enviou a arte da letra-caixa (`letra_caixa.ai`). O Claude extraiu a marca e o símbolo:
- sem a frase "UNIDADE SHOPPING ESTAÇÃO";
- sem redesenho, com o branco virando transparência;
- em `apps/web/public/brand/`, junto com o ícone da aba (o símbolo branco sobre `#15335e`), no commit `8483c37`.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 8 arquivos, todos no escopo da T-0020 |
| `pnpm check --e2e` (Prettier, lint, tipos, OpenAPI, segredos, auditoria) | ✅ |
| Vitest | ✅ contratos 156, web 1.760, API 963 |
| E2E com mocks e axe | ✅ 215 de 215 |

## O que mudou

- **Barra lateral:**
  - expandida, a marca completa como imagem (176 px, acima do mínimo de 120 px);
  - compacta, o símbolo (32 px);
  - o link mantém o `aria-label`, e a imagem é decorativa (`alt=""`).
- **Login:** a marca branca num bloco azul-marinho (`bg-brand-900`), nos dois temas.
- **Ícone da aba:** `src/app/icon.png`, no lugar do `favicon.ico` antigo.
- **Legenda** "CRM · Gestão integrada": saiu da marca, porque a arte já diz "Clínica de vacinação". O rodapé do login continua com o nome do CRM.
- **Nenhum filtro, recoloração ou desenho novo.**

## Pendência do proprietário

O manual exige que o Departamento de Publicidade e Promoção aprove todo layout com o logotipo.
