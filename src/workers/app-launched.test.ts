import { describe, expect, it } from 'vitest';
import { appLaunched } from './app-launched.js';

describe('appLaunched', () => {
  it('reads the app off the lines a worker prints when it puts one on a phone, and nothing off the rest', () => {
    expect(appLaunched(['$ xcrun simctl launch F4AD-1 dev.briefy.fixture', 'dev.briefy.fixture: 36206'])).toBe('dev.briefy.fixture');
    expect(appLaunched(['› Opening on iPhone 17 Pro (dev.briefy.fixture)'])).toBe('dev.briefy.fixture');
    expect(appLaunched(['adb shell am start -n dev.briefy.fixture/.MainActivity'])).toBe('dev.briefy.fixture');
    expect(appLaunched(['adb shell monkey -p dev.briefy.fixture -c android.intent.category.LAUNCHER 1'])).toBe('dev.briefy.fixture');
    expect(appLaunched(['npm run ios', 'Metro waiting on exp://192.168.1.9:8081'])).toBeNull();
    expect(appLaunched([])).toBeNull();
  });
});
