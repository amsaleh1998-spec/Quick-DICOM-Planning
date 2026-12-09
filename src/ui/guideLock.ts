// The surgical guide designer is under development: it stays behind a password until it is ready.
// This is a gate for an unfinished module, not security – the password is in the page's code.
// Unlocked, it stays unlocked until the tab is closed (sessionStorage; in memory where that is
// blocked). While locked nothing of the designer is reachable: its panel shows the lock screen, the
// guide export and the calibration pieces are hidden, the designer's code is not loaded, and a
// project's saved guide is kept in the file untouched – neither shown nor built.

const KEY = 'qdp.guideUnlocked';
const PASSWORD = '2255';
let unlockedHere = false;

export function guideUnlocked(): boolean {
  if (unlockedHere) return true;
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Unlock with this password: true when it is right. */
export function unlockGuide(password: string): boolean {
  if (password.trim() !== PASSWORD) return false;
  unlockedHere = true;
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // (storage blocked: unlocked for this page only)
  }
  return true;
}
