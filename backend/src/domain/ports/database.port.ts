import { DatabaseDriver } from '../../backups/domain/entities/backup.entity';







export interface DatabaseAdapterPort {
  readonly driver: DatabaseDriver;
  readonly targetSummary: string;

  



  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;

  


  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;

  


  execute(sql: string, params?: unknown[]): Promise<{ changes: number; lastInsertId?: number }>;

  


  ping(): Promise<boolean>;

  


  close(): Promise<void>;
}
