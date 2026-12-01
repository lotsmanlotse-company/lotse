// Everything that only exists in the installed desktop app: its icon, the tray icon with the
// minutes until leaving, the floating mini window, the global shortcut and system notifications.
// Each piece may be refused or missing; the page works without all of them.

export type Mode = "full" | "mini";

const FULL = { width: 1000, height: 740, minWidth: 380, minHeight: 520 };
const MINI = { frame: false, alwaysOnTop: true, resizable: false, width: 360, height: 128 };

export const SHORTCUT = "CmdOrCtrl+Shift+L";
export const RED = "#e4002b";

export interface Shell {
  installed: boolean;
  canInstall: boolean;
  mode: Mode;
  install(): Promise<string>;
  permissions(): Promise<Record<string, string>>;
  askPermissions(): Promise<Record<string, string>>;
  managePermissions(): Promise<void>;
  setMode(m: Mode): Promise<void>;
  notify(text: string): Promise<boolean>;
  tray(minutes: number | undefined, tooltip: string, menu: { label: string; click: () => void }[]): Promise<void>;
  shortcut(fn: () => void): Promise<boolean>;
  show(): Promise<void>;
}

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  return [c, c.getContext("2d")!];
}

/** App icon: a red signal square with a white «L» and a timetable rule. */
export function drawAppIcon(): string {
  const [c, g] = canvas(256);
  g.fillStyle = RED;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#fff";
  g.fillRect(40, 40, 176, 14);
  g.font = "800 168px Archivo, 'Arial Black', Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.fillText("L", 128, 222);
  return c.toDataURL("image/png");
}

/** Tray icon: minutes until leaving on red (a coloured icon reads on dark and light taskbars). */
export function drawTrayIcon(minutes: number | undefined): string {
  const [c, g] = canvas(64);
  g.fillStyle = RED;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const text = minutes === undefined ? "L" : minutes > 99 ? "99" : String(Math.max(0, minutes));
  g.font = `800 ${text.length > 1 ? 40 : 48}px Archivo, 'Arial Black', Arial, sans-serif`;
  g.fillText(text, 32, 35);
  return c.toDataURL("image/png");
}

export function readMode(): Mode {
  try {
    return localStorage.getItem("lotse.mode") === "mini" ? "mini" : "full";
  } catch {
    return "full";
  }
}

function writeMode(m: Mode) {
  try {
    localStorage.setItem("lotse.mode", m);
  } catch {
    /* stays full */
  }
}

export async function makeShell(desktop: any): Promise<Shell> {
  const app = desktop?.window ? desktop : null;
  let mode: Mode = app ? readMode() : "full";
  let installState = "unavailable";
  try {
    installState = (await desktop?.install?.state?.()) ?? "unavailable";
  } catch {
    /* not offered */
  }
  if (app) {
    app.app?.dock?.setIcon(drawAppIcon()).catch(() => undefined);
    try {
      // Same options on every load, or the window rebuilds forever.
      await app.window.setOptions(mode === "mini" ? MINI : FULL);
    } catch {
      if (mode === "mini") {
        mode = "full";
        writeMode("full");
        await app.window.setOptions(FULL).catch(() => undefined);
      }
    }
  }
  const perm = async (): Promise<Record<string, string>> => {
    if (!app) return {};
    try {
      return await app.permissions.state();
    } catch {
      return {};
    }
  };
  let trayKey = "";
  return {
    installed: !!app,
    canInstall: !app && installState === "available",
    mode,
    async install() {
      try {
        return await desktop.install.request();
      } catch {
        return "failed";
      }
    },
    permissions: perm,
    async askPermissions() {
      if (!app) return {};
      try {
        return await app.permissions.request(["notifications", "menu-bar", "shortcuts", "overlay"]);
      } catch {
        return perm();
      }
    },
    async managePermissions() {
      await app?.permissions.manage().catch(() => undefined);
    },
    async setMode(m) {
      if (!app || m === mode) return;
      writeMode(m);
      try {
        await app.window.setOptions(m === "mini" ? MINI : FULL); // the window rebuilds and the page reloads
      } catch {
        writeMode(mode);
        throw new Error("Мини-окну нужно разрешение «поверх окон» (overlay).");
      }
    },
    async notify(text) {
      if (!app) return false;
      try {
        await app.notification.show({ body: text.length > 300 ? `${text.slice(0, 297)}…` : text });
        return true;
      } catch {
        return false;
      }
    },
    async tray(minutes, tooltip, menu) {
      if (!app) return;
      const key = `${minutes}|${tooltip}|${menu.map((m) => m.label).join(",")}`;
      if (key === trayKey) return;
      try {
        await app.tray.set({ icon: drawTrayIcon(minutes), iconIsTemplate: false, title: minutes === undefined ? "" : `${minutes}′`, toolTip: tooltip.slice(0, 100), menu });
        trayKey = key;
      } catch {
        /* menu bar not allowed: the window still shows everything */
      }
    },
    async shortcut(fn) {
      if (!app) return false;
      try {
        return await app.globalShortcut.register(SHORTCUT, fn);
      } catch {
        return false;
      }
    },
    async show() {
      await app?.window.show().catch(() => undefined);
    },
  };
}
