import { Pool } from 'pg';
import { DatabaseAdapterPort } from '../../../domain/ports/database.port';

/**
 * Converte placeholders posicionais `?` (padrão interno dos repositórios)
 * para placeholders `$1, $2, ...` exigidos pelo driver `pg` do PostgreSQL.
 */
export function convertPlaceholdersToPostgres(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => {
    idx += 1;
    return `$${idx}`;
  });
}

/**
 * Adapter de banco de dados remoto/servidor baseado no driver oficial `pg` (`Pool`).
 *
 * Implementação:
 * - Gerencia connection pool via `pg.Pool` com suporte opcional a SSL (`DATABASE_SSL=true`).
 * - Traduz automaticamente placeholders `?` para `$1..$n` via `convertPlaceholdersToPostgres`.
 * - Inputs: `connectionString` (`DATABASE_URL`) e SQL parametrizado.
 * - Outputs: linhas tipadas (`query`/`queryOne`), contagem de linhas afetadas (`execute`) e healthcheck (`ping`).
 * - Limites/falhas: exige que `DATABASE_URL` seja fornecido quando `DATABASE_DRIVER=postgres`
 *   e que `database/schema.postgres.sql` esteja aplicado no banco de destino.
 */
export class PostgresDatabaseAdapter implements DatabaseAdapterPort {
  readonly driver = 'postgres' as const;
  readonly targetSummary: string;
  private readonly pool: Pool;

  constructor(connectionString: string, ssl = false) {
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL é obrigatório quando DATABASE_DRIVER=postgres. Configure no arquivo .env.',
      );
    }
    this.targetSummary = this.maskCredentials(connectionString);
    this.pool = new Pool({
      connectionString,
      ssl: ssl ? { rejectUnauthorized: false } : undefined,
      max: 20,
      idleTimeoutMillis: 30_000,
    });
  }

  private maskCredentials(url: string): string {
    return url.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@');
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const pgSql = convertPlaceholdersToPostgres(sql);
    const result = await this.pool.query(pgSql, params);
    return result.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async execute(
    sql: string,
    params: unknown[] = [],
  ): Promise<{ changes: number; lastInsertId?: number }> {
    let pgSql = convertPlaceholdersToPostgres(sql);
    const isInsert = /^\s*INSERT\s+INTO\s+(accountants|call_logs)\b/i.test(pgSql);
    if (isInsert && !/\bRETURNING\b/i.test(pgSql)) {
      pgSql = `${pgSql} RETURNING id`;
    }
    const result = await this.pool.query(pgSql, params);
    const insertedId =
      result.rows?.[0] && typeof result.rows[0].id !== 'undefined'
        ? Number(result.rows[0].id)
        : undefined;
    return {
      changes: result.rowCount ?? 0,
      lastInsertId: insertedId,
    };
  }

  async ping(): Promise<boolean> {
    try {
      const row = await this.queryOne<{ ok: number }>('SELECT 1 AS ok');
      return Number(row?.ok) === 1;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
