import mysql, { type Pool, type PoolConnection, type RowDataPacket, type ResultSetHeader } from 'mysql2/promise';
import { env } from './env';

export const pool: Pool = mysql.createPool({
  host: env.mysqlHost,
  port: env.mysqlPort,
  user: env.mysqlUser,
  password: env.mysqlPassword,
  database: env.mysqlDatabase,
  charset: 'utf8mb4',
  timezone: 'Z',
  connectionLimit: 10,
  waitForConnections: true,
  enableKeepAlive: true,
  supportBigNumbers: true,
  bigNumberStrings: false,
});

export type Db = Pool | PoolConnection;
export type Row = RowDataPacket;
export type InsertResult = ResultSetHeader;

export async function query<T extends Row = Row>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await db.query<T[]>(sql, params);
  return rows;
}

export async function execute(db: Db, sql: string, params: unknown[] = []): Promise<InsertResult> {
  const [result] = await db.query<InsertResult>(sql, params);
  return result;
}

export async function withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      // rollback 失败时忽略，保留原始错误
    }
    throw error;
  } finally {
    conn.release();
  }
}

export function isDbReadyError(error: unknown): boolean {
  const codes = new Set([
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'PROTOCOL_CONNECTION_LOST',
    'ER_ACCESS_DENIED_ERROR',
    'ER_BAD_DB_ERROR',
  ]);
  return typeof error === 'object' && error !== null && 'code' in error && codes.has(String((error as { code?: string }).code));
}
