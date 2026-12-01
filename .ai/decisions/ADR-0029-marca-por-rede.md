# ADR-0029 — Marca por rede (M15d)

- **Status:** proposto (01/12/2026, Fase B do M15, quarto bloco; decisão M15-4 do proprietário). Só a API: as telas
  são do Codex. O número pode mudar na junção.
- **Contexto:**
  - a marca é fixa no web: a identidade da Saúde Livre (21/11) na barra, no login e nos impressos, e o aviso fixo
    "Ambiente de demonstração · dados fictícios";
  - a decisão M15-4 pede:
    - o logotipo e o nome da rede na barra e nos impressos;
    - no login, a marca do endereço;
    - o aviso de demonstração só fora de produção;
  - a análise (3.4) guarda o logotipo no banco, com até 200 KB, servido pela própria API, dentro da CSP.

## Decisão

1. **Marca da rede** (`tenant_brands`, uma linha por rede, RLS):
   - nome de exibição opcional, de 2 a 60 caracteres (sem ele, vale o nome da rede);
   - logotipo PNG, JPEG ou WebP, até 200 KB, com lados de 16 a 4096 px.
2. **Envio do logotipo.** O corpo do `PUT /settings/brand/logo` é a própria imagem. O leitor cru vale só nessa rota,
   e só para esses tipos.
   - O tipo é conferido pelos bytes (PNG/IHDR, JPEG/SOF, WebP/VP8, VP8L ou VP8X) e precisa bater com o
     `Content-Type`.
   - **SVG não entra**, porque pode levar script.
   - Gravado com o SHA-256, que serve de ETag e de versão da URL.
   - A remoção (`DELETE /settings/brand/logo?sha256=`) só vale com o SHA-256 do logotipo atual, como um If-Match: uma
     tela desatualizada não tira um logotipo mais novo.
3. **Na sessão:** `SessionContext` ganha `brand` (nome e `logoUrl` versionada) e `demonstration`.
   - O logotipo sai de `GET /brand/logo`, para qualquer sessão completa da rede, com cache privado de longo prazo,
     porque a URL muda com a versão.
   - A barra e os impressos (cartão de vacinas, recibos) usam essa marca. O desenho é do Codex.
4. **No login, a marca do endereço.** Os endereços ficam em `tenant_domains` (RLS):
   - só a plataforma cadastra, com `platform tenant-domain --slug --add/--remove`, registrado na auditoria da
     plataforma;
   - a rede só os lê nas configurações;
   - `GET /public/brand?host=` e `GET /public/brand/logo?host=` (sem sessão) usam as funções SECURITY DEFINER
     `public_brand_by_host` e `public_brand_logo_by_host`. Elas devolvem só o nome e o logotipo, **nunca o id da rede**;
   - num endereço sem rede, `tenant: null` e vale a marca do produto;
   - o web passa o endereço em que a pessoa está. Um endereço forjado só mostra a marca pública de outro domínio, o
     mesmo que visitar esse domínio.
5. **Demonstração.** Variável nova `DATA_ENVIRONMENT`:
   - `demonstration` é o padrão, e é o caso da homologação em ccasaude.com, com dados fictícios;
   - `real` só com `NODE_ENV=production` e depois da decisão sobre dados reais;
   - `demonstration` é verdadeiro fora de `real`.
6. **Exportação da rede (ADR-0027):** o arquivo do logotipo fica de fora, porque a rede tem o original; o resumo e as
   dimensões saem. A falha fechada da exportação pegou a coluna binária nova antes da classificação, como previsto.

## Consequências

- Contratos 0.30.3 (provisório):
  - `tenant-brand.ts`;
  - `SessionContext.brand` e `SessionContext.demonstration`;
  - o problema `brand.logo_invalid`;
  - as ações de auditoria `settings.brand_updated`, `settings.brand_logo_updated` e `settings.brand_logo_removed`.
- `tenant_brands` e `tenant_domains` entram nas listas de limpeza, na matriz de RLS e na suíte de isolamento.
- Produção: apontar o DNS do domínio da rede para o servidor e acrescentar o domínio no Coolify (certificado). Isso é
  operação, sem custo para a plataforma (o domínio é da rede, análise seção 6).
