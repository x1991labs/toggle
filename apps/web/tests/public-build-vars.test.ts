import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script without type declarations
import { publicBuildVars } from '../scripts/public-build-vars.mjs';

describe('publicBuildVars', () => {
  it('passes only NEXT_PUBLIC_* string vars to the build', () => {
    const vars = {
      NEXT_PUBLIC_POSTHOG_KEY: 'phc_test',
      NEXT_PUBLIC_POSTHOG_UI_HOST: 'https://us.posthog.com',
      POSTHOG_HOST: 'https://us.i.posthog.com',
      TOGGLE_PUBLIC_REGISTRATION: '1',
      NEXT_PUBLIC_NOT_A_STRING: 3,
    };
    expect(publicBuildVars(vars, {})).toEqual({
      NEXT_PUBLIC_POSTHOG_KEY: 'phc_test',
      NEXT_PUBLIC_POSTHOG_UI_HOST: 'https://us.posthog.com',
    });
  });

  it('keeps a value already set in the shell', () => {
    expect(publicBuildVars({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_config' }, { NEXT_PUBLIC_POSTHOG_KEY: 'phc_shell' })).toEqual({});
  });

  it('treats an empty shell value as unset', () => {
    expect(publicBuildVars({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_config' }, { NEXT_PUBLIC_POSTHOG_KEY: '' })).toEqual({
      NEXT_PUBLIC_POSTHOG_KEY: 'phc_config',
    });
  });

  it('handles an environment with no vars', () => {
    expect(publicBuildVars(undefined, {})).toEqual({});
  });
});
