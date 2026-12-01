import { type FileHandle, open, unlink } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

/**
 * Para onde vai a senha provisória gerada por um comando local (admin:bootstrap, admin:recover).
 *
 * A decisão do proprietário é "senha provisória exibida uma única vez no terminal". Um stdout
 * que não é TTY (pipeline, CI, comando avulso no Coolify) costuma ir para log persistente, e
 * quem lesse esse log nas 72 h de validade faria o primeiro acesso no lugar do titular. Por
 * isso, fora de um terminal o comando exige um destino explícito:
 * - `--credentials-file <caminho>`: arquivo novo com permissão 0600, só com a senha e a validade;
 * - `--print-password`: opt-in consciente para imprimir no stdout, com aviso no stderr.
 */
export type CredentialsOutput =
  { kind: 'terminal' } | { kind: 'stdout'; warning: string } | { kind: 'file'; path: string };

export class CredentialsOutputError extends Error {
  override readonly name = 'CredentialsOutputError';
}

export interface CredentialsOutputOptions {
  /** `process.stdout.isTTY`: só um terminal de verdade recebe a senha sem pedido explícito. */
  stdoutIsTTY: boolean;
  credentialsFile?: string | undefined;
  printPassword?: boolean | undefined;
  /** Base dos caminhos relativos (o pnpm roda o script na pasta do pacote; use INIT_CWD). */
  baseDir?: string | undefined;
}

export const CREDENTIALS_OPTIONS_HELP = `  --credentials-file <caminho>
                       grava a senha provisória num arquivo NOVO (permissão 0600) em vez de
                       exibi-la; obrigatório fora de um terminal, salvo --print-password
  --print-password     fora de um terminal, imprime a senha na saída padrão mesmo assim
                       (pode acabar em log; prefira --credentials-file)`;

const PRINT_WARNING =
  'AVISO: --print-password: a saída padrão não é um terminal e a senha provisória vai para ela ' +
  '(pode acabar em log). Prefira --credentials-file <caminho>.';

export function chooseCredentialsOutput(options: CredentialsOutputOptions): CredentialsOutput {
  const { credentialsFile, printPassword = false } = options;
  if (credentialsFile !== undefined) {
    if (printPassword) {
      throw new CredentialsOutputError('Use --credentials-file OU --print-password, não os dois.');
    }
    if (credentialsFile.trim() === '') {
      throw new CredentialsOutputError('--credentials-file precisa de um caminho de arquivo.');
    }
    const path = isAbsolute(credentialsFile)
      ? credentialsFile
      : resolve(options.baseDir ?? process.cwd(), credentialsFile);
    return { kind: 'file', path };
  }
  if (options.stdoutIsTTY) return { kind: 'terminal' };
  if (printPassword) return { kind: 'stdout', warning: PRINT_WARNING };
  throw new CredentialsOutputError(
    'A saída padrão não é um terminal: a senha provisória não é impressa (iria para log). ' +
      'Use --credentials-file <caminho> (arquivo novo, permissão 0600) ou, conscientemente, --print-password.',
  );
}

export interface DeliveredCredentials {
  email: string;
  temporaryPassword: string;
  expiresAt: Date;
}

const formatExpiry = (expiresAt: Date, timezone: string) =>
  `${expiresAt.toLocaleString('pt-BR', { timeZone: timezone })} (${timezone})`;

/** Linhas do quadro final no stdout. A senha só aparece quando o destino é o terminal/stdout. */
export function credentialsLines(
  output: CredentialsOutput,
  credentials: DeliveredCredentials,
  timezone: string,
): string[] {
  const line = '='.repeat(68);
  const expires = formatExpiry(credentials.expiresAt, timezone);
  if (output.kind === 'file') {
    return [
      line,
      ` SENHA PROVISÓRIA gravada em: ${output.path}`,
      '   (arquivo novo, permissão 0600). Entregue pessoalmente e APAGUE o arquivo em seguida.',
      `   E-mail:      ${credentials.email}`,
      `   Válida até:  ${expires}`,
      ' No primeiro acesso: troca obrigatória da senha e cadastro do MFA (app autenticador).',
      line,
    ];
  }
  return [
    line,
    ' SENHA PROVISÓRIA — exibida UMA única vez. Anote e entregue pessoalmente.',
    `   E-mail:      ${credentials.email}`,
    `   Senha:       ${credentials.temporaryPassword}`,
    `   Válida até:  ${expires}`,
    ' No primeiro acesso: troca obrigatória da senha e cadastro do MFA (app autenticador).',
    line,
  ];
}

/**
 * Arquivo de credenciais criado ANTES de o comando gravar no banco (`wx`: falha se o caminho
 * já existir, inclusive link simbólico; permissão 0600). Se o comando não chegar a gerar a
 * senha, `discard()` apaga o arquivo vazio.
 */
export class CredentialsFile {
  private closed = false;

  private constructor(
    private readonly handle: FileHandle,
    readonly path: string,
  ) {}

  static async create(path: string): Promise<CredentialsFile> {
    try {
      const handle = await open(path, 'wx', 0o600);
      return new CredentialsFile(handle, path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const reason =
        code === 'EEXIST'
          ? 'o arquivo já existe (não é sobrescrito)'
          : code === 'ENOENT'
            ? 'a pasta não existe'
            : (code ?? 'erro desconhecido');
      throw new CredentialsOutputError(`--credentials-file ${path}: ${reason}. Nada foi gravado.`);
    }
  }

  /** Grava só a senha e a validade (sem o e-mail: o arquivo sozinho não é uma credencial completa). */
  async save(credentials: DeliveredCredentials, timezone: string): Promise<void> {
    const content =
      `Senha provisória: ${credentials.temporaryPassword}\n` +
      `Válida até: ${formatExpiry(credentials.expiresAt, timezone)} · ${credentials.expiresAt.toISOString()}\n`;
    await this.handle.writeFile(content, 'utf8');
    await this.handle.sync();
    await this.close();
  }

  /** Grava linhas livres (ex.: a senha da exportação da rede, ADR-0027), com o mesmo arquivo novo 0600. */
  async saveLines(lines: readonly string[]): Promise<void> {
    await this.handle.writeFile(`${lines.join('\n')}\n`, 'utf8');
    await this.handle.sync();
    await this.close();
  }

  async discard(): Promise<void> {
    await this.close();
    await unlink(this.path).catch(() => undefined);
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}

/** Abre o arquivo de credenciais quando o destino for arquivo (antes de qualquer escrita no banco). */
export const openCredentialsSink = (output: CredentialsOutput): Promise<CredentialsFile | null> =>
  output.kind === 'file' ? CredentialsFile.create(output.path) : Promise.resolve(null);
