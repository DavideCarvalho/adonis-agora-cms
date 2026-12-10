import { describe, expect, it } from 'vitest';
import { CONFIG_ELEMENT_ID, injectDataBlock, panelShellAction } from './cms_admin_provider.js';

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
