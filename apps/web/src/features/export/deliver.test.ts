import { describe, expect, it } from 'vitest';
import { canShareFile, sanitizeFilename } from './deliver';

describe('sanitizeFilename', () => {
  it('strips filesystem-unsafe characters', () => {
    expect(sanitizeFilename('Report: Q1/Q2 * Draft?')).toBe('Report- Q1-Q2 - Draft-');
  });

  it('collapses whitespace', () => {
    expect(sanitizeFilename('a   b\t\nc')).toBe('a b c');
  });

  it('falls back to "document" for empty input', () => {
    expect(sanitizeFilename('   ')).toBe('document');
  });

  it('truncates very long names', () => {
    expect(sanitizeFilename('x'.repeat(300)).length).toBe(150);
  });
});

describe('canShareFile', () => {
  it('is false when navigator.share is missing', () => {
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    expect(canShareFile(file)).toBe(false);
  });

  it('is false when canShare rejects the file', () => {
    const nav = navigator as unknown as { share?: unknown; canShare?: unknown };
    nav.share = async () => undefined;
    nav.canShare = () => false;
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    expect(canShareFile(file)).toBe(false);
    delete nav.share;
    delete nav.canShare;
  });

  it('is true when the full detection chain passes', () => {
    const nav = navigator as unknown as { share?: unknown; canShare?: unknown };
    nav.share = async () => undefined;
    nav.canShare = () => true;
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    expect(canShareFile(file)).toBe(true);
    delete nav.share;
    delete nav.canShare;
  });
});
