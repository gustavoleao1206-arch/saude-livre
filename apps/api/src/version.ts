import { readFileSync } from 'node:fs';

// Funciona tanto a partir de src/ (testes) quanto de dist/ (build): ambos ficam em apps/api/.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

export const APP_VERSION: string = pkg.version;
