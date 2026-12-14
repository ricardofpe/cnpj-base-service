import { DatabaseDriver } from '../entities/backup.entity';

/**
 * Port de abstração de conexão de banco de dados (Hexagonal Architecture).
 *
 * Permite alternar entre SQLite local (`node:sqlite`) e PostgreSQL remoto (`pg`)
 * apenas trocando variáveis de ambiente, sem alterar regras de negócio ou repositórios de domínio.
 */
export interface DatabaseAdapterPort {
  readonly driver: DatabaseDriver;
  readonly targetSummary: string;

  /**
   * Executa uma consulta SQL parametrizada usando placeholders posicionais (`?` convertidos
   * automaticamente para `$1..$n` no adapter PostgreSQL) e retorna todas as linhas.
   */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;

  /**
   * Executa uma consulta SQL parametrizada retornando apenas a primeira linha ou `null`.
   */
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;

  /**
   * Executa um comando DML (INSERT, UPDATE, DELETE) retornando linhas afetadas e `lastInsertId` quando aplicável.
   */
  execute(sql: string, params?: unknown[]): Promise<{ changes: number; lastInsertId?: number }>;

  /**
   * Verifica a conectividade e integridade básica da instância de banco ativa.
   */
  ping(): Promise<boolean>;

  /**
   * Encerra conexões abertas com segurança no desligamento da aplicação.
   */
  close(): Promise<void>;
}
