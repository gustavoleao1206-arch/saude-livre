// Health check do container de produção (Coolify: comando `node /app/infra/production/healthcheck.mjs`,
// a cada 15 s, timeout de 10 s; o HEALTHCHECK do Dockerfile usa os mesmos valores). A imagem não tem
// curl nem wget.
//
// Saudável quando:
// - o web responde 200 em /login (página pública, não depende da API nem do banco); e
// - a API responde em /api/v1/health: 200 (banco ok) ou 503 (banco fora do ar).
//
// 503 da API conta como "de pé" de propósito: reiniciar o container não conserta o banco, e
// tirá-lo do Traefik só trocaria a tela de erro do sistema por um 404 da borda. O estado do
// banco é conferido pela URL pública https://<domínio>/api/v1/health depois de cada deploy.
const TIMEOUT_MS = 3000;

async function status(url) {
  const resposta = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  await resposta.body?.cancel();
  return resposta.status;
}

try {
  const [web, api] = await Promise.all([
    status('http://127.0.0.1:3100/login'),
    status('http://127.0.0.1:3333/api/v1/health'),
  ]);
  process.exit(web === 200 && (api === 200 || api === 503) ? 0 : 1);
} catch {
  process.exit(1);
}
