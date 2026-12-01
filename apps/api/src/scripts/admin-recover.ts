import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { createPrismaClient, databaseNameOf } from '../core/prisma/create-prisma-client.js';
import {
  chooseCredentialsOutput,
  type CredentialsFile,
  type CredentialsOutput,
  CredentialsOutputError,
  CREDENTIALS_OPTIONS_HELP,
  credentialsLines,
  openCredentialsSink,
} from './cli/credentials-output.js';
import {
  findRecoveryTarget,
  RecoveryInputError,
  RecoveryRefusedError,
  type RecoveryResult,
  type RecoveryTarget,
  runAdminRecovery,
} from './recover/run-recovery.js';

// Recuperação local de lock-out do administrador (M01, 2.5): nova senha provisória, MFA
// apagado, sessões revogadas e vínculo de administrador da rede garantido.
// Uso: pnpm --filter @sl/api admin:recover --email <e-mail> [--help]
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const HELP = `Uso: pnpm --filter @sl/api admin:recover --email <e-mail> [opções]

Recupera o acesso de um administrador da rede que ficou sem entrar (lock-out): senha
provisória perdida ou vencida, app autenticador e códigos de recuperação perdidos, conta
bloqueada ou desativada. Numa única transação:
  - gera uma NOVA SENHA PROVISÓRIA (72 h, troca obrigatória no próximo acesso);
  - apaga o MFA (app autenticador e códigos de recuperação): o cadastro é refeito no acesso;
  - revoga todas as sessões e dispositivos confiáveis da conta;
  - reativa e desbloqueia a conta;
  - garante o vínculo de rede no papel "Administrador da rede" e devolve a esse papel todas as
    permissões padrão dele que faltarem (uma conta que não era administradora PASSA A SER);
  - registra tudo na auditoria, sem ator, com origem admin:recover.
Conecta com DATABASE_MIGRATION_URL (papel de migração). Num terminal, mostra a conta e pede
confirmação; fora dele (ou com --non-interactive), exige --yes. Saída 2 = e-mail sem usuário.

Opções:
  --email <e-mail>     conta a recuperar  [SL_RECOVER_EMAIL]
  --tenant <rede>      identificador da rede, quando o e-mail tem conta em mais de uma (M15b)
  --yes                confirma sem perguntar (obrigatório fora de um terminal)
  --non-interactive    não pergunta nada; falha se faltar dado
${CREDENTIALS_OPTIONS_HELP}
  --help               mostra esta ajuda
`;

const out = (text = '') => process.stdout.write(`${text}\n`);
const yesNo = (value: boolean) => (value ? 'sim' : 'não');

function parseOptions() {
  return parseArgs({
    options: {
      email: { type: 'string' },
      tenant: { type: 'string' },
      yes: { type: 'boolean', default: false },
      'non-interactive': { type: 'boolean', default: false },
      'credentials-file': { type: 'string' },
      'print-password': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  }).values;
}
type Options = ReturnType<typeof parseOptions>;

function describeTarget(target: RecoveryTarget): void {
  const locked = target.lockedUntil && target.lockedUntil > new Date() ? ' (bloqueada por tentativas)' : '';
  out(`\nRede: ${target.tenant.name}`);
  out(`Conta: ${target.user.name} <${target.user.email}>`);
  out(`Situação: ${target.user.status === 'active' ? 'ativa' : 'DESATIVADA'}${locked}`);
  out(`Administrador da rede: ${yesNo(target.isNetworkAdmin)} · MFA cadastrado: ${yesNo(target.mfaEnrolled)}`);
  out(`Sessões ativas: ${target.activeSessions} · Dispositivos confiáveis: ${target.activeTrustedDevices}`);
  if (!target.isNetworkAdmin) {
    out('ATENÇÃO: esta conta NÃO é administradora da rede e passará a ser (vínculo de rede).');
  }
}

function printResult(result: RecoveryResult, output: CredentialsOutput): void {
  const a = result.actions;
  out(`\nConta recuperada: ${result.user.name} (${result.tenant.name}).`);
  out(
    `  MFA apagado: ${yesNo(a.mfaRemoved)} · sessões revogadas: ${a.sessionsRevoked} · ` +
      `dispositivos revogados: ${a.trustedDevicesRevoked}`,
  );
  if (a.reactivated) out('  Conta reativada.');
  if (a.membershipCreated) out('  Vínculo de rede no papel "Administrador da rede" criado.');
  if (a.systemRolesCreated.length > 0) out(`  Papéis do sistema criados: ${a.systemRolesCreated.join(', ')}.`);
  if (a.permissionsRestored.length > 0) out(`  Permissões devolvidas ao papel: ${a.permissionsRestored.join(', ')}.`);
  const credentials = { email: result.user.email, ...result.credentials };
  credentialsLines(output, credentials, result.timezone).forEach((line) => out(line));
}

async function main(): Promise<number> {
  let values: Options;
  try {
    values = parseOptions();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error, '\nVeja --help.');
    return 1;
  }
  if (values.help) {
    out(HELP);
    return 0;
  }

  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    console.error('DATABASE_MIGRATION_URL ausente (papel de migração). Configure o .env da raiz.');
    return 1;
  }

  // Destino da senha decidido (e o arquivo criado) ANTES de perguntar ou gravar qualquer coisa.
  let output: CredentialsOutput;
  let sink: CredentialsFile | null;
  try {
    output = chooseCredentialsOutput({
      stdoutIsTTY: Boolean(process.stdout.isTTY),
      credentialsFile: values['credentials-file'],
      printPassword: values['print-password'],
      baseDir: process.env.INIT_CWD,
    });
    sink = await openCredentialsSink(output);
  } catch (error) {
    if (error instanceof CredentialsOutputError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }

  let delivered = false;
  try {
    const code = await recover(url, values, output, sink);
    delivered = code === 0;
    return code;
  } finally {
    if (!delivered) await sink?.discard();
  }
}

async function recover(
  url: string,
  values: Options,
  output: CredentialsOutput,
  sink: CredentialsFile | null,
): Promise<number> {
  const interactive = !values['non-interactive'] && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive && !values.yes) {
    console.error('Fora de um terminal (ou com --non-interactive), confirme a recuperação com --yes.');
    return 1;
  }

  out(`Saúde Livre CRM — recuperação de acesso do administrador (banco: ${databaseNameOf(url)})`);
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const owner = createPrismaClient(url, { max: 2 });
  try {
    let email = (values.email ?? process.env.SL_RECOVER_EMAIL ?? '').trim();
    if (!email && rl) email = (await rl.question('E-mail da conta a recuperar: ')).trim();
    if (!email) {
      console.error('Informe a conta com --email <e-mail> (ou SL_RECOVER_EMAIL).');
      return 1;
    }

    const target = await findRecoveryTarget(owner, email, values.tenant);
    describeTarget(target);
    if (rl && !values.yes) {
      const confirm = (await rl.question('\nRecuperar esta conta? [s/N] ')).trim().toLowerCase();
      if (confirm !== 's' && confirm !== 'sim') {
        out('Cancelado. Nada foi gravado.');
        return 1;
      }
    }

    if (output.kind === 'stdout') console.error(output.warning);
    const result = await runAdminRecovery(owner, {
      email,
      expectedUserId: target.user.id,
      ...(values.tenant ? { tenantSlug: values.tenant } : {}),
    });
    if (sink) {
      try {
        await sink.save({ email: result.user.email, ...result.credentials }, result.timezone);
      } catch (error) {
        console.error(
          `\nConta recuperada, mas a senha provisória não pôde ser gravada em ${sink.path} ` +
            `(${error instanceof Error ? error.message : String(error)}). Rode o comando de novo.`,
        );
        return 1;
      }
    }
    printResult(result, output);
    return 0;
  } catch (error) {
    return reportFailure(error);
  } finally {
    rl?.close();
    await owner.$disconnect();
  }
}

function reportFailure(error: unknown): number {
  // Ctrl+D/Ctrl+C numa pergunta do terminal.
  if (error instanceof Error && error.name === 'AbortError') {
    out('\nCancelado. Nada foi gravado.');
    return 1;
  }
  if (error instanceof RecoveryInputError) {
    console.error(`\n--email: ${error.message}`);
    return 1;
  }
  if (error instanceof RecoveryRefusedError) {
    console.error(`\n${error.message}`);
    return 2;
  }
  // Mensagem do banco sem pilha (nunca contém a senha).
  console.error('\nFalha na recuperação:', error instanceof Error ? error.message : error);
  return 1;
}

process.exitCode = await main();
