// The Testing module: tools that are still under development (the surgical guide designer, the
// alignment of a jaw without teeth). It stays behind a password until they are ready.
// This is a gate for unfinished tools, not security – the password is in the page's code.
// Unlocked, it stays unlocked until the tab is closed (sessionStorage; in memory where that is
// blocked). While locked nothing in it is reachable: its panel shows the lock screen, the guide
// export and the calibration pieces are hidden, the designer's code is not loaded, and a project's
// saved guide is kept in the file untouched – neither shown nor built.

const KEY = 'qdp.guideUnlocked';
const PASSWORD = '2255';
let unlockedHere = false;

export function testingUnlocked(): boolean {
  if (unlockedHere) return true;
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Unlock with this password: true when it is right. */
export function unlockTesting(password: string): boolean {
  if (password.trim() !== PASSWORD) return false;
  unlockedHere = true;
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // (storage blocked: unlocked for this page only)
  }
  return true;
}

export type TestingTool = 'guide' | 'gingiva';

/** The tool shown in the Testing panel (null: the list of tools). */
export const testing: { tool: TestingTool | null; onChange: () => void } = { tool: null, onChange: () => {} };

export function openTestingTool(tool: TestingTool | null) {
  testing.tool = tool;
  testing.onChange();
}
