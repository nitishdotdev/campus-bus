import { z } from 'zod';

/** An error with an HTTP status and a stable, machine-readable code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function fail(status: number, code: string, message: string, details?: unknown): HttpError {
  return new HttpError(status, code, message, details);
}

/** Validates a request body. Unknown keys are rejected (schemas are strict). */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    throw fail(
      400,
      'VALIDATION_FAILED',
      'Request validation failed',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  return result.data;
}

/** Parses a positive integer route parameter; anything else is simply "not found". */
export function idParam(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw fail(404, 'NOT_FOUND', 'Not found');
  return n;
}

export function pagination(query: Record<string, unknown>, max = 100): { limit: number; offset: number } {
  const rawLimit = Number(query.limit ?? 50);
  const rawOffset = Number(query.offset ?? 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(max, Math.max(1, Math.trunc(rawLimit) || 50)) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.min(1_000_000, Math.max(0, Math.trunc(rawOffset) || 0)) : 0;
  return { limit, offset };
}

export const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);

/**
 * Shapes a paged list. Rows carry `total` from a window count (`count(*) OVER()`), which
 * is removed from each item. An empty page reports total 0.
 */
export function page<T extends { total?: unknown }>(rows: T[], limit: number, offset: number): { items: Omit<T, 'total'>[]; total: number; limit: number; offset: number } {
  const total = rows[0] ? Number(rows[0].total) : 0;
  return {
    items: rows.map(({ total: _total, ...rest }) => rest as Omit<T, 'total'>),
    total,
    limit,
    offset
  };
}
