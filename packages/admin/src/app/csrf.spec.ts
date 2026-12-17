import { describe, expect, it } from 'vitest';
import { csrfHeaders } from './csrf.js';

describe('csrfHeaders', () => {
  it('sends the cookie value when Shield set it', () => {
    expect(csrfHeaders(() => 'XSRF-TOKEN=e%3Agcm.v1%3Aabc.def.ghi')).toEqual({
      'x-xsrf-token': 'e%3Agcm.v1%3Aabc.def.ghi',
    });
  });

  it('picks the cookie out of a crowded jar', () => {
    const jar = 'adonis-session=s%3Axyz; XSRF-TOKEN=e%3Agcm.v1%3Atok.aaa.bbb; theme=dark';

    expect(csrfHeaders(() => jar)).toEqual({ 'x-xsrf-token': 'e%3Agcm.v1%3Atok.aaa.bbb' });
  });

  it('sends nothing instead of throwing when the jar is unreadable (sandboxed document)', () => {
    expect(
      csrfHeaders(() => {
        throw new DOMException('sandboxed', 'SecurityError');
      }),
    ).toEqual({});
  });

  it('sends nothing when the app has no cookie (CSRF disabled, or first request)', () => {
    expect(csrfHeaders(() => 'adonis-session=s%3Axyz')).toEqual({});
    expect(csrfHeaders(() => '')).toEqual({});
  });
});
