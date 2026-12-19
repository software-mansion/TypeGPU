import { beforeEach } from 'vitest';

// Every generation error carries its position, and a position holds the path of the checkout.
// Tests that check positions ask for them in their own `beforeEach`. The import waits for the
// test file's own imports, so that a module the file mocks is not loaded before its mock.
beforeEach(async () => {
  const { setGlobalErrorSourcePreference } = await import('typegpu');
  setGlobalErrorSourcePreference('none');
});
