import { describe, expect, test } from 'vitest';
import { defineConfig } from '../../src/config/define_config.js';
import { hostnameTenant, resolveTenancy } from '../../src/config/types.js';

/**
 * The tenancy resolver is what the provider, the compiler and the CLI all read the strategy from,
 * so its defaults are part of the contract. Row tenancy is exercised end to end in
 * `test/repository/access.spec.ts`; this pins the resolution itself, including the database
 * strategy that no runtime path consumes yet.
 */
describe('hostnameTenant', () => {
  test('takes the leftmost subdomain', () => {
    expect(hostnameTenant({ hostname: 'acme.example.com' })).toBe('acme');
    expect(hostnameTenant({ hostname: 'acme.example.co.uk' })).toBe('acme');
  });

  test('ignores a port', () => {
    expect(hostnameTenant({ hostname: 'acme.example.com:3333' })).toBe('acme');
  });

  test('a bare domain has no tenant', () => {
    expect(hostnameTenant({ hostname: 'example.com' })).toBeNull();
    expect(hostnameTenant({ hostname: 'localhost' })).toBeNull();
    expect(hostnameTenant({ hostname: 'localhost:3333' })).toBeNull();
  });

  test('reserved subdomains are not tenants', () => {
    expect(hostnameTenant({ hostname: 'www.example.com' })).toBeNull();
    expect(hostnameTenant({ hostname: 'admin.example.com' })).toBeNull();
  });

  test('a custom resolver wins over the default', () => {
    const tenancy = resolveTenancy(
      defineConfig({
        tenancy: { strategy: 'row', resolve: ({ path }) => path ?? null },
      }),
    );

    expect(tenancy.resolve({ hostname: 'acme.example.com', path: 'from-header' })).toBe(
      'from-header',
    );
  });
});

describe('resolveTenancy', () => {
  test('no tenancy configured means a single instance', () => {
    const tenancy = resolveTenancy(defineConfig({}));

    expect(tenancy).toMatchObject({ strategy: 'single', required: false, column: null });
    expect(tenancy.resolve({ hostname: 'acme.example.com' })).toBeNull();
    expect(tenancy.connection).toBeNull();
  });

  test('row tenancy scopes by column and requires a tenant by default', () => {
    const tenancy = resolveTenancy(defineConfig({ tenancy: { strategy: 'row' } }));

    expect(tenancy).toMatchObject({ strategy: 'row', required: true, column: '_tenant_id' });
    expect(tenancy.connection).toBeNull();
  });

  test('row tenancy can be optional', () => {
    const tenancy = resolveTenancy(defineConfig({ tenancy: { strategy: 'row', required: false } }));
    expect(tenancy.required).toBe(false);
  });

  test('database tenancy has no tenant column and carries the connection resolver', () => {
    const connection = (tenant: string) => `tenant_${tenant}`;
    const tenancy = resolveTenancy(defineConfig({ tenancy: { strategy: 'database', connection } }));

    // Isolation comes from the connection, so there is no row to filter on.
    expect(tenancy).toMatchObject({ strategy: 'database', column: null, required: false });
    expect(tenancy.connection?.('acme')).toBe('tenant_acme');
  });

  test('database tenancy still resolves the tenant from the request', () => {
    const tenancy = resolveTenancy(defineConfig({ tenancy: { strategy: 'database' } }));

    expect(tenancy.connection).toBeNull();
    expect(tenancy.resolve({ hostname: 'globex.example.com' })).toBe('globex');
  });
});
