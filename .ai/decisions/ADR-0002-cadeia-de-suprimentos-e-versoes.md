# ADR-0002 — Cadeia de suprimentos e versões fixadas

- **Status:** aceito (06/11/2026)

## Decisões

1. **pnpm 12** com políticas no `pnpm-workspace.yaml`:
   - `minimumReleaseAge: 20160` (14 dias) em **modo estrito** — versões recentes só entram por exceção revisada em `minimumReleaseAgeExclude`.
   - `trustPolicy: no-downgrade` — recusa versões publicadas com menos garantias de proveniência que as anteriores (sinal de possível sequestro).
   - `blockExoticSubdeps: true` — transitivas não vêm de git/tarball.
   - `strictDepBuilds: true` + `allowBuilds` — scripts de instalação bloqueados salvo revisão.
   - `saveExact`, `engineStrict`, lockfile congelado no CI.
2. **Node 26 LTS (26.13)** e **TypeScript 6.0.3**. O TypeScript 7 (compilador nativo) foi descartado por ora: o `typescript-eslint` 8.72 suporta apenas `<6.1`.
3. **Prisma 7.9.0** (e não 7.10.x): as versões 7.10.0/7.10.1 do pacote `prisma` foram publicadas pela conta `prismabot` **sem atestado de proveniência**, enquanto a 7.9.0 tem proveniência SLSA via GitHub Actions; o pnpm acusou "trust downgrade". A conta é oficial da Prisma, mas preferimos a versão com cadeia de confiança completa. Reavaliar quando houver 7.10.x+/8.x estável com proveniência.
4. **Recharts 3.10.1** (e não 3.8.0 sugerida pelo shadcn): a 3.8.0 depende de `reselect@5.1.1`, publicada sem proveniência; a 3.10.1 usa `reselect@5.2.0`, com proveniência.

## Exceções registradas

| Pacote | Motivo |
|---|---|
| `semver@6.3.2` (idade mínima) | Publicado em 02/11/2026 por GitHub Actions do repositório npm/node-semver com proveniência SLSA v1; o pnpm não recua para 6.3.1 nas faixas `^6.3.1` usadas por `@babel/*`/`eslint-plugin-*`. |

## Scripts de instalação revisados

| Pacote | Decisão | Motivo |
|---|---|---|
| `@prisma/engines` | permitido | baixa o schema engine oficial (migrações) |
| `prisma` | bloqueado | apenas verificação de ambiente |
| `@scarf/scarf` | bloqueado | telemetria de instalação (scarf.sh) trazida por `swagger-ui-dist` |
| `@swc/core`, `esbuild` | bloqueado | binários nativos já chegam por optionalDependencies |
| `sharp`, `unrs-resolver` | bloqueado | padrão do template do Next |

Telemetria da CLI do Prisma desligada (`CHECKPOINT_DISABLE=1`).
