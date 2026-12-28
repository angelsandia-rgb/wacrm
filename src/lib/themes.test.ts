import { describe, expect, it } from 'vitest';
import { availableThemes, DEFAULT_THEME, isThemeId, THEME_IDS, THEMES } from './themes';

describe('availableThemes', () => {
  it('hides flagged themes from accounts without the flag', () => {
    for (const flags of [[], null, undefined, ['ai_test_contacts_only']]) {
      expect(availableThemes(flags).map((t) => t.id)).not.toContain('cielo');
    }
  });

  it('offers the flagged theme once the account has the flag', () => {
    expect(availableThemes(['theme_cielo'])).toHaveLength(THEMES.length);
  });

  it('never gates the default theme', () => {
    expect(availableThemes([]).map((t) => t.id)).toContain(DEFAULT_THEME);
  });

  it('registers metadata for every id', () => {
    expect(THEMES.map((t) => t.id).sort()).toEqual([...THEME_IDS].sort());
    expect(isThemeId('cielo')).toBe(true);
  });
});
