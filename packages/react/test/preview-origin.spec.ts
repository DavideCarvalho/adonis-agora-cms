import { describe, expect, it } from 'vitest';
import { previewOriginFor } from '../src/preview.js';

const normal = {
  origin: 'http://100.71.100.47:3333',
  href: 'http://100.71.100.47:3333/admin#/collections/pages/home',
};

// A panel embedded in a sandboxed frame: opaque origin, real href.
const sandboxed = { origin: 'null', href: normal.href };

describe('previewOriginFor', () => {
  it('resolves a same-origin preview URL to the panel origin', () => {
    expect(previewOriginFor('/preview?token=abc', normal)).toBe(normal.origin);
    expect(previewOriginFor('preview?token=abc', normal)).toBe(normal.origin);
  });

  it('keeps an absolute preview URL on its own origin', () => {
    expect(previewOriginFor('https://site.example/preview', normal)).toBe('https://site.example');
  });

  it('does not throw on an opaque origin — the sandboxed panel case', () => {
    expect(() => previewOriginFor('/preview?token=abc', sandboxed)).not.toThrow();
    // An opaque target matches no specific origin: post to '*'.
    expect(previewOriginFor('/preview?token=abc', sandboxed)).toBe('*');
  });

  it('falls back to * when nothing parses', () => {
    expect(previewOriginFor('http://[invalid', { origin: 'null', href: 'also invalid' })).toBe('*');
  });
});
