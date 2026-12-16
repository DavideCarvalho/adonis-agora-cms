import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFIG_ELEMENT_ID,
  ejectedAdminDirs,
  injectDataBlock,
  panelShellAction,
} from './cms_admin_provider.js';

const read = (html: string) =>
  JSON.parse(new RegExp(`id="${CONFIG_ELEMENT_ID}">(.*?)</script>`).exec(html)?.[1] ?? 'null');

describe('injectDataBlock', () => {
  it('puts the shell fields in a JSON data block before </head>', () => {
    const fields = {
      switcher: { endpoint: '/api/cms/consoles', others: 2 },
      viewer: { label: 'Ann' },
    };
    const html = injectDataBlock('<html><head><title>x</title></head><body></body></html>', fields);
    expect(html).toContain(`<script type="application/json" id="cms-config">`);
    expect(html.indexOf('cms-config')).toBeLessThan(html.indexOf('</head>'));
    expect(read(html)).toEqual(fields);
  });

  it('escapes what could close the element, and keeps `$` patterns literal', () => {
    const fields = { viewer: { label: '</script><script>alert(1)</script> $& $1 &amp;' } };
    const html = injectDataBlock('<head></head>', fields);
    expect(html).not.toContain('</script><script>');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(read(html)).toEqual(fields);
  });
});

describe('panelShellAction', () => {
  it('serves the shell when the console allows the request', () => {
    expect(panelShellAction({ allowed: true })).toEqual({ type: 'serve' });
  });

  it('redirects a page navigation to a same-origin sign-in path', () => {
    expect(
      panelShellAction({
        allowed: false,
        reason: 'unauthenticated',
        redirectTo: '/login?next=/admin',
      }),
    ).toEqual({ type: 'redirect', to: '/login?next=/admin' });
  });

  it('denies instead of redirecting off-origin', () => {
    expect(panelShellAction({ allowed: false, redirectTo: '//evil.example/phish' })).toEqual({
      type: 'deny',
      status: 403,
      message: 'Forbidden: you may not open the CMS panel.',
    });
    expect(panelShellAction({ allowed: false, redirectTo: 'https://evil.example/' }).type).toBe(
      'deny',
    );
    // Browsers normalize backslashes to slashes in special URLs: `/\evil.example`
    // is protocol-relative in Location headers, so it must be refused too.
    expect(panelShellAction({ allowed: false, redirectTo: '/\\evil.example' }).type).toBe('deny');
    expect(panelShellAction({ allowed: false, redirectTo: '/login\r\nSet-Cookie: x=1' }).type).toBe(
      'deny',
    );
  });

  it('answers 401 unauthenticated and 403 forbidden, failing closed on no verdict', () => {
    expect(panelShellAction({ allowed: false, reason: 'unauthenticated' }).status).toBe(401);
    expect(panelShellAction({ allowed: false, reason: 'forbidden' }).status).toBe(403);
    expect(panelShellAction(undefined)).toEqual({
      type: 'deny',
      status: 403,
      message: 'Forbidden: you may not open the CMS panel.',
    });
  });
});

describe('ejectedAdminDirs', () => {
  it('reports no ejected project in a bare app root', async () => {
    const appRoot = await mkdtemp(join(tmpdir(), 'cms-naked-app-'));
    try {
      expect(ejectedAdminDirs(appRoot)).toEqual({
        project: join(appRoot, 'resources/js/admin'),
        dist: join(appRoot, 'resources/js/admin/dist'),
        hasProject: false,
        hasBuild: false,
      });
    } finally {
      await rm(appRoot, { recursive: true, force: true });
    }
  });

  it('detects the project and its build when present', async () => {
    const appRoot = await mkdtemp(join(tmpdir(), 'cms-ejected-app-'));
    try {
      const project = join(appRoot, 'resources/js/admin');
      await mkdir(join(project, 'dist'), { recursive: true });
      await writeFile(join(project, 'vite.config.ts'), 'export default {};\n');
      await writeFile(join(project, 'dist/index.html'), '<html></html>\n');
      expect(ejectedAdminDirs(appRoot)).toMatchObject({ hasProject: true, hasBuild: true });
    } finally {
      await rm(appRoot, { recursive: true, force: true });
    }
  });
});
