import { describe, expect, it } from 'vitest';
import {
  anyAuthorize,
  authorizeByToken,
  normalizeConsoleAuthorizeResult,
  resolveConsoleAuthorize,
} from '../../src/console/authorize.js';

function ctxWith(headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return {
    request: { header: (name: string) => headers[name.toLowerCase()] },
    ...extra,
  } as never;
}

describe('normalizeConsoleAuthorizeResult', () => {
  it('only lets true or { allowed: true } through', () => {
    expect(normalizeConsoleAuthorizeResult(true)).toEqual({ allowed: true });
    expect(normalizeConsoleAuthorizeResult({ allowed: true })).toEqual({ allowed: true });
    expect(normalizeConsoleAuthorizeResult(false)).toMatchObject({ status: 403 });
    expect(normalizeConsoleAuthorizeResult(undefined)).toMatchObject({ status: 403 });
    expect(normalizeConsoleAuthorizeResult('yes')).toMatchObject({ status: 403 });
  });

  it('maps unauthenticated to 401 and a redirect to 302', () => {
    expect(normalizeConsoleAuthorizeResult({ allowed: false, reason: 'unauthenticated' })).toEqual({
      allowed: false,
      status: 401,
      reason: 'unauthenticated',
    });
    expect(normalizeConsoleAuthorizeResult({ redirectTo: '/login' })).toEqual({
      allowed: false,
      status: 302,
      redirectTo: '/login',
    });
    expect(normalizeConsoleAuthorizeResult({ redirectTo: '' })).toMatchObject({ status: 403 });
  });
});

describe('resolveConsoleAuthorize', () => {
  it('calls a function with the context', async () => {
    const guard = resolveConsoleAuthorize(async (ctx) =>
      (ctx as { request: { header(n: string): string | undefined } }).request.header('x-me')
        ? true
        : { allowed: false, reason: 'unauthenticated' as const },
    );
    expect(await guard(ctxWith({ 'x-me': 'ann' }))).toEqual({ allowed: true });
    expect(await guard(ctxWith())).toMatchObject({ status: 401 });
  });

  it('builds an authorizer class through the container resolver', async () => {
    class Gate {
      authorize() {
        return { allowed: false, reason: 'forbidden' as const };
      }
    }
    const made: unknown[] = [];
    const ctx = ctxWith(
      {},
      {
        containerResolver: {
          make: async (ctor: unknown) => {
            made.push(ctor);
            return new (ctor as new () => Gate)();
          },
        },
      },
    );
    const guard = resolveConsoleAuthorize(Gate);
    expect(await guard(ctx)).toMatchObject({ status: 403 });
    expect(made).toEqual([Gate]);
  });

  it('fails closed when the authorizer throws', async () => {
    const guard = resolveConsoleAuthorize(() => {
      throw new Error('boom');
    });
    const decision = await guard(ctxWith());
    expect(decision).toMatchObject({ status: 403, reason: 'forbidden' });
    expect((decision as { error?: Error }).error?.message).toBe('boom');
  });
});

describe('authorizeByToken', () => {
  it('throws at config time without a token', () => {
    expect(() => authorizeByToken({ token: '' })).toThrow(/non-empty/);
    expect(() => authorizeByToken({ token: undefined })).toThrow(/non-empty/);
  });

  it('allows the bearer token and refuses everything else as unauthenticated', async () => {
    const guard = resolveConsoleAuthorize(authorizeByToken({ token: 's3cret' }));
    expect(await guard(ctxWith({ authorization: 'Bearer s3cret' }))).toEqual({ allowed: true });
    expect(await guard(ctxWith({ authorization: 'Bearer wrong' }))).toMatchObject({ status: 401 });
    expect(await guard(ctxWith())).toMatchObject({ status: 401 });
  });
});

describe('anyAuthorize', () => {
  it('allows when any check allows, and prefers a redirect over the denials', async () => {
    const guard = resolveConsoleAuthorize(
      anyAuthorize(authorizeByToken({ token: 's3cret' }), () => ({ redirectTo: '/login' })),
    );
    expect(await guard(ctxWith({ authorization: 'Bearer s3cret' }))).toEqual({ allowed: true });
    expect(await guard(ctxWith())).toEqual({ allowed: false, status: 302, redirectTo: '/login' });
  });

  it('throws when given no authorizer', () => {
    expect(() => anyAuthorize()).toThrow(/at least one/);
  });
});
