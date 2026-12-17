import type { AccessFn } from '../config/types.js';

/** Principal resolution contract — implemented by each auth integration. */
export type CmsAuthAdapter = {
  resolveUser(context: unknown): Promise<unknown | null>;
};

/**
 * Adapts `@adonis-agora/authkit` sessions without importing it.
 *
 * The host passes a function that reads its own session (`ctx.auth.user`, a guard, a JWT), so
 * the CMS never assumes an auth implementation.
 */
export function authkitAdapter(options: {
  resolveUser: (context: unknown) => unknown | Promise<unknown>;
}): CmsAuthAdapter {
  return {
    async resolveUser(context) {
      const user = await options.resolveUser(context);
      return user ?? null;
    },
  };
}

type AuthkitContext = { auth?: { check?(): Promise<unknown>; user?: unknown } };

/** The part of `@adonis-agora/authkit-client`'s `Identity` the CMS principal reads. */
export type AuthkitIdentityLike = {
  userId: string;
  email?: string;
  globalRoles?: string[];
  profile?: { name?: string };
  orgId?: string | null;
  orgSlug?: string | null;
  orgRole?: string | null;
};

/**
 * The CMS principal for an authkit identity: the `sub` claim as `id`, so access rules see the
 * same person in every app, the profile name/email as labels, and `globalRoles` where
 * `requiresRole` (and `@adonis-agora/authz`) look for them.
 */
export function userFromAuthkitIdentity(identity: AuthkitIdentityLike): Record<string, unknown> {
  return {
    id: identity.userId,
    ...(identity.email ? { email: identity.email } : {}),
    ...(identity.profile?.name ? { fullName: identity.profile.name } : {}),
    ...(identity.globalRoles ? { globalRoles: identity.globalRoles } : {}),
    ...(identity.orgId ? { orgId: identity.orgId } : {}),
    ...(identity.orgSlug ? { orgSlug: identity.orgSlug } : {}),
    ...(identity.orgRole ? { orgRole: identity.orgRole } : {}),
  };
}

type AuthkitSurface = { getIdentity?: () => Promise<AuthkitIdentityLike | null> };

/**
 * `@adonis-agora/authkit-client` for the request's principal: the session identity from
 * `ctx.authkit` (1.x) or `ctx.auth` when it is authkit's authenticator (0.x), mapped by
 * {@link userFromAuthkitIdentity}. Failing that, `@adonisjs/auth` through `ctx.auth` — checks the
 * session itself, so the CMS routes need no `silentAuth` middleware. A failed check or an
 * unreadable session is anonymous, never an error.
 */
export function authkitAuth(): CmsAuthAdapter {
  return {
    async resolveUser(context) {
      const holder = context as { authkit?: AuthkitSurface } & AuthkitContext;
      const surface =
        typeof holder.authkit?.getIdentity === 'function'
          ? holder.authkit
          : typeof (holder.auth as AuthkitSurface | undefined)?.getIdentity === 'function'
            ? (holder.auth as AuthkitSurface)
            : undefined;
      if (surface) {
        try {
          const identity = await surface.getIdentity?.();
          return identity ? userFromAuthkitIdentity(identity) : null;
        } catch {
          return null;
        }
      }
      const auth = holder.auth;
      if (!auth) return null;
      try {
        await auth.check?.();
        return auth.user ?? null;
      } catch {
        return null;
      }
    },
  };
}

/** Access function that only requires an authenticated principal. */
export const requiresUser: AccessFn = ({ user }) => Boolean(user);

type RoleBearer = { role?: unknown; roles?: unknown; globalRoles?: unknown };

function rolesOf(user: RoleBearer): string[] {
  const found: string[] = [];
  if (typeof user.role === 'string') found.push(user.role);
  for (const list of [user.roles, user.globalRoles]) {
    if (!Array.isArray(list)) continue;
    for (const role of list) if (typeof role === 'string') found.push(role);
  }
  return found;
}

/**
 * Access function that requires one of the given roles. It reads `user.role`, a `user.roles` array
 * and authkit's `user.globalRoles`, so it works with your own user model and with an authkit
 * identity user alike.
 */
export function requiresRole(...roles: readonly string[]): AccessFn {
  return ({ user }) => {
    if (!user || typeof user !== 'object') return false;
    return rolesOf(user as RoleBearer).some((role) => roles.includes(role));
  };
}
