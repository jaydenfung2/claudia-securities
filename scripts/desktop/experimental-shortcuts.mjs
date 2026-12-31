// Shared helper to point Windows Start Menu and Desktop shortcuts at the permanent
// auto-updating Claudia Securities Experimental launcher executable.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Updates both the Start Menu and Desktop shortcuts (when those directories exist) so they
 * always launch `pinnedExe` (`Claudia-Securities-Experimental.exe`) rather than bypassing
 * the auto-updater by pointing straight at `claudia-securities.exe`.
 */
export function updateExperimentalShortcuts({ installDir, pinnedExe, iconPath }) {
  if (process.platform !== "win32") return;
  if (!existsSync(pinnedExe)) return;

  const targets = [];
  if (process.env.APPDATA) {
    targets.push(
      join(
        process.env.APPDATA,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Claudia Securities Experimental.lnk",
      ),
    );
  }
  if (process.env.USERPROFILE) {
    const desktopDir = join(process.env.USERPROFILE, "Desktop");
    if (existsSync(desktopDir)) {
      targets.push(join(desktopDir, "Claudia Securities Experimental.lnk"));
    }
  }

  const psEscape = (s) => s.replace(/'/g, "''");
  const iconValue = existsSync(iconPath) ? `${iconPath},0` : `${pinnedExe},0`;

  for (const shortcutPath of targets) {
    const psScript =
      `$ws = New-Object -ComObject WScript.Shell; ` +
      `$sc = $ws.CreateShortcut('${psEscape(shortcutPath)}'); ` +
      `$sc.TargetPath = '${psEscape(pinnedExe)}'; ` +
      `$sc.WorkingDirectory = '${psEscape(installDir)}'; ` +
      `$sc.IconLocation = '${psEscape(iconValue)}'; ` +
      `$sc.Description = 'Claudia Securities Experimental (auto-updating launcher)'; ` +
      `$sc.Save()`;
    const res = spawnSync("powershell.exe", ["-NoProfile", "-Command", psScript], {
      stdio: "inherit",
    });
    if (res.status === 0) {
      console.log(`Updated shortcut: ${shortcutPath} -> ${pinnedExe}`);
    } else {
      console.warn(`Could not update shortcut at ${shortcutPath}.`);
    }
  }
}
