import { describe, expect, it } from 'vitest';
import {
  authkitAuth,
  requiresRole,
  userFromAuthkitIdentity,
} from '../../src/integrations/authkit.js';

const identity = {
  userId: 'user-1',
  email: 'ann@example.com',
  globalRoles: ['ADMIN'],
  profile: { name: 'Ann Example' },
  orgSlug: 'acme',
};

describe('userFromAuthkitIdentity', () => {
  it('maps sub, labels and global roles onto the CMS principal', () => {
    expect(userFromAuthkitIdentity(identity)).toEqual({
      id: 'user-1',
      email: 'ann@example.com',
      fullName: 'Ann Example',
      globalRoles: ['ADMIN'],
      orgSlug: 'acme',
    });
  });
});

describe('authkitAuth', () => {
  const auth = authkitAuth();

  it('resolves the authkit-client 1.x session from ctx.authkit', async () => {
    const user = await auth.resolveUser({ authkit: { getIdentity: async () => identity } });
    expect(user).toMatchObject({ id: 'user-1', globalRoles: ['ADMIN'] });
    expect(await requiresRole('ADMIN')({ user } as never)).toBe(true);
  });

  it('resolves the 0.x authenticator from ctx.auth.getIdentity', async () => {
    const user = await auth.resolveUser({ auth: { getIdentity: async () => identity } });
    expect(user).toMatchObject({ id: 'user-1', email: 'ann@example.com' });
  });

  it('an unreadable or absent session is anonymous, never an error', async () => {
    await expect(
      auth.resolveUser({
        authkit: {
          getIdentity: async () => {
            throw new Error('bad cookie');
          },
        },
      }),
    ).resolves.toBeNull();
    await expect(
      auth.resolveUser({ authkit: { getIdentity: async () => null } }),
    ).resolves.toBeNull();
    await expect(auth.resolveUser({})).resolves.toBeNull();
  });

  it('falls back to an @adonisjs/auth guard on ctx.auth', async () => {
    const user = { id: 7, role: 'editor' };
    const resolved = await auth.resolveUser({
      auth: {
        check: async () => true,
        user,
      },
    });
    expect(resolved).toBe(user);
  });
});
