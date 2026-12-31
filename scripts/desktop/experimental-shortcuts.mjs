// Shared helpers to keep Windows Experimental shortcuts pointing at the permanent
// auto-updating launcher and to install/swap binaries even while the app is open.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Best-effort cleanup of previously rotated `claudia-securities.old*.exe` files.
 */
export function cleanupOldExperimentalBinaries(installDir) {
  try {
    if (!existsSync(installDir)) return;
    for (const name of readdirSync(installDir)) {
      if (!/^claudia-securities\.old(\.\d+)?\.exe$/i.test(name)) continue;
      try {
        rmSync(join(installDir, name), { force: true });
      } catch {
        // Still locked by a running instance; try again next update.
      }
    }
  } catch {
    // Non-fatal cleanup.
  }
}

/**
 * Installs `srcExe` to `destExe`. On Windows NTFS, a running executable cannot be
 * overwritten in place (EBUSY/EPERM), but it CAN be renamed aside while running,
 * allowing the new binary to take its exact path immediately so the next launch
 * always runs the newest version even if triggered directly.
 */
export function installBinaryInPlace({ srcExe, destExe, stampPath, stampJson, pendingExe, pendingStamp }) {
  const dir = dirname(destExe);
  mkdirSync(dir, { recursive: true });
  cleanupOldExperimentalBinaries(dir);

  const clearPending = () => {
    for (const f of [pendingExe, pendingStamp]) {
      if (!f) continue;
      try {
        if (existsSync(f)) rmSync(f, { force: true });
      } catch {
        // Non-fatal cleanup.
      }
    }
  };

  try {
    copyFileSync(srcExe, destExe);
    writeFileSync(stampPath, stampJson);
    clearPending();
    return { mode: "copied" };
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code !== "EBUSY" && code !== "EPERM") {
      throw err;
    }
    if (existsSync(destExe)) {
      const oldExe = join(dir, `claudia-securities.old.${Date.now()}.exe`);
      try {
        renameSync(destExe, oldExe);
        copyFileSync(srcExe, destExe);
        writeFileSync(stampPath, stampJson);
        clearPending();
        return { mode: "swapped-live", oldExe };
      } catch (swapErr) {
        // Attempt to restore destExe if rename succeeded but copy failed.
        if (!existsSync(destExe) && existsSync(oldExe)) {
          try {
            renameSync(oldExe, destExe);
          } catch {
            // Fall through to staging report below.
          }
        }
        try {
          if (pendingExe && pendingStamp) {
            copyFileSync(srcExe, pendingExe);
            writeFileSync(pendingStamp, stampJson);
            return { mode: "staged", error: swapErr };
          }
        } catch (stageErr) {
          return { mode: "failed", error: stageErr };
        }
        return { mode: "failed", error: swapErr };
      }
    }
    try {
      if (pendingExe && pendingStamp) {
        copyFileSync(srcExe, pendingExe);
        writeFileSync(pendingStamp, stampJson);
        return { mode: "staged", error: err };
      }
    } catch (stageErr) {
      return { mode: "failed", error: stageErr };
    }
    return { mode: "failed", error: err };
  }
}

/**
 * Updates Start Menu, Desktop, and existing Taskbar pinned shortcuts so they always
 * launch `pinnedExe` (`Claudia-Securities-Experimental.exe`) rather than bypassing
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
    const taskbarPin = join(
      process.env.APPDATA,
      "Microsoft",
      "Internet Explorer",
      "Quick Launch",
      "User Pinned",
      "TaskBar",
      "Claudia Securities Experimental.lnk",
    );
    if (existsSync(taskbarPin)) {
      targets.push(taskbarPin);
    }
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
