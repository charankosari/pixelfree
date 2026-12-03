// Thin adb wrapper: read the on-screen UI tree and act like a finger would.
// Works the same for React Native, Flutter and native Android apps, because it only
// uses what Android accessibility exposes (visible text / content-desc + bounds).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export class Device {
  constructor({ serial, adb = 'adb' } = {}) {
    this.adb = adb;
    this.base = serial ? ['-s', serial] : [];
  }

  async sh(...args) {
    const { stdout } = await run(this.adb, [...this.base, 'shell', ...args], { maxBuffer: 16 << 20 });
    return stdout;
  }

  async exec(...args) {
    const { stdout } = await run(this.adb, [...this.base, 'exec-out', ...args], { maxBuffer: 16 << 20 });
    return stdout;
  }

  /** Visible UI nodes: { label, clickable, x1, y1, x2, y2, cx, cy }. */
  async nodes() {
    let xml = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        xml = await this.exec('uiautomator', 'dump', '/dev/tty');
        if (xml.includes('<hierarchy')) break;
      } catch {
        /* "could not get idle state" while animating: retry */
      }
      await sleep(400);
    }
    const out = [];
    for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
      const attrs = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], decode(a[2])]));
      const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attrs.bounds ?? '');
      if (!b) continue;
      const [x1, y1, x2, y2] = b.slice(1).map(Number);
      if (x2 <= x1 || y2 <= y1) continue;
      // Flutter puts text in content-desc (sometimes several lines merged); RN/Views use text.
      const labels = [attrs.text, ...(attrs['content-desc'] ?? '').split('\n')]
        .map((s) => (s ?? '').trim())
        .filter(Boolean);
      for (const label of labels) {
        out.push({
          label,
          clickable: attrs.clickable === 'true',
          editable: attrs.class === 'android.widget.EditText',
          x1, y1, x2, y2,
          cx: Math.round((x1 + x2) / 2),
          cy: Math.round((y1 + y2) / 2),
        });
      }
      if (labels.length === 0 && attrs.class === 'android.widget.EditText') {
        out.push({ label: '', clickable: true, editable: true, x1, y1, x2, y2, cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2) });
      }
    }
    return out;
  }

  async screenSize() {
    const s = await this.sh('wm', 'size');
    const m = /(\d+)x(\d+)\s*$/m.exec(s.trim());
    return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: 1080, h: 2400 };
  }

  tap(x, y) {
    return this.sh('input', 'tap', String(x), String(y));
  }

  /** Several taps back to back, as fast as `input` allows (~150-300 ms apart: a rage tap).
   *  Sequential on purpose: parallel injections overlap and read as a multi-finger gesture. */
  rapidTaps(x, y, n) {
    return this.sh(Array.from({ length: n }, () => `input tap ${x} ${y}`).join('; '));
  }

  swipe(x1, y1, x2, y2, ms = 300) {
    return this.sh('input', 'swipe', ...[x1, y1, x2, y2, ms].map(String));
  }

  /** Types ASCII text into the focused field (spaces need %s for `input text`). */
  type(text) {
    return this.sh('input', 'text', text.replace(/ /g, '%s').replace(/([&|;<>()$`\\"'*?#~])/g, '\\$1'));
  }

  key(code) {
    return this.sh('input', 'keyevent', String(code));
  }
  back() {
    return this.key(4);
  }
  home() {
    return this.key(3);
  }

  async adbCmd(...args) {
    const { stdout } = await run(this.adb, [...this.base, ...args], { maxBuffer: 16 << 20 });
    return stdout;
  }

  /** A real fresh install, exactly like a user installing from the store. */
  async reinstall(pkg, apk) {
    await this.adbCmd('uninstall', pkg).catch(() => {});
    await this.adbCmd('install', apk);
  }

  /** Same state as a fresh install, without reinstalling: no data, permissions not asked yet. */
  async resetApp(pkg) {
    await this.sh('pm', 'clear', pkg);
    for (const perm of ['android.permission.POST_NOTIFICATIONS']) {
      await this.sh('pm', 'revoke', pkg, perm).catch(() => {});
      await this.sh('pm', 'clear-permission-flags', pkg, perm, 'user-set', 'user-fixed').catch(() => {});
    }
  }

  clearData(pkg) {
    return this.sh('pm', 'clear', pkg);
  }
  forceStop(pkg) {
    return this.sh('am', 'force-stop', pkg);
  }
  async launch(pkg) {
    await this.sh('monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1');
  }
  async foreground() {
    const s = await this.sh('dumpsys', 'activity', 'activities');
    return /mResumedActivity.*? ([\w.]+)\//.exec(s)?.[1] ?? /ResumedActivity.*? ([\w.]+)\//.exec(s)?.[1] ?? '';
  }
}

function decode(s) {
  return s
    .replace(/&#10;/g, '\n')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
