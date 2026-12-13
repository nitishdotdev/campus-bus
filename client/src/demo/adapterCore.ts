import { ApiError } from '../lib/api';
import type { DemoWorkspace } from './store';

// Shared types and validation helpers for the demo transport. Route tables (student, driver, admin) import
// from here so none of them needs to import the adapter itself.

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Context {
  workspace: DemoWorkspace;
  nowMs: number;
  params: string[];
  body: unknown;
  query: URLSearchParams;
}

export type Handler = (ctx: Context) => unknown;

export interface Route {
  method: Method;
  pattern: RegExp;
  handler: Handler;
}

export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}

export function bodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) fail(400, 'INVALID_INPUT', 'The request body is not valid.');
  return body as Record<string, unknown>;
}

export function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) fail(400, 'INVALID_INPUT', `${label} must be a positive whole number.`);
  return value;
}

/** Paging with the same defaults and clamping as the server's list endpoints. */
export function pageOf(query: URLSearchParams, max: number): { limit: number; offset: number } {
  const limit = Math.min(max, Math.max(1, Number(query.get('limit') ?? 50) || 50));
  const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
  return { limit, offset };
}

/** Wraps a full list in the paged envelope the Admin pages read: items, total, limit and offset. */
export function paged<T>(all: T[], query: URLSearchParams, max: number) {
  const { limit, offset } = pageOf(query, max);
  return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
}
