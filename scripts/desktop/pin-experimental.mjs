// Installs a permanent, pinnable Claudia Securities Experimental launcher executable
// that checks for updates and rebuilds in place before opening the app.
// Usage: npm run app:pin:experimental [-- --skip-build]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { root, srcTauri } from "./_util.mjs";

const skipBuild = process.argv.includes("--skip-build");
const installDir =
  process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "Claudia Securities Experimental")
    : join(homedir(), ".claudia-securities", "experimental");

mkdirSync(installDir, { recursive: true });

const configPath = join(installDir, "launcher-config.json");
const launcherScript = join(root, "scripts", "desktop", "experimental-launcher.mjs");

writeFileSync(
  configPath,
  JSON.stringify({ repoDir: root, nodePath: process.execPath }, null, 2),
);
console.log(`Wrote launcher config to ${configPath}`);

const pinnedExe = join(installDir, "Claudia-Securities-Experimental.exe");

if (process.platform === "win32") {
  const cscPath = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
  if (!existsSync(cscPath)) {
    console.error(`Could not find C# compiler at ${cscPath}.`);
    process.exit(1);
  }

  const iconPath = join(srcTauri, "icons-experimental", "icon.ico");
  if (!existsSync(iconPath)) {
    console.error(`Experimental icon not found at ${iconPath}.`);
    process.exit(1);
  }

  const escapeCs = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const csSource = `using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        string nodePath = "${escapeCs(process.execPath)}";
        string scriptPath = "${escapeCs(launcherScript)}";
        if (!File.Exists(nodePath))
        {
            MessageBox.Show("Node.js was not found at " + nodePath, "Claudia Securities Experimental", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        if (!File.Exists(scriptPath))
        {
            MessageBox.Show("Launcher script was not found at " + scriptPath, "Claudia Securities Experimental", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        var psi = new ProcessStartInfo
        {
            FileName = nodePath,
            Arguments = "\\"" + scriptPath + "\\" --gui",
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(scriptPath)
        };
        try
        {
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            MessageBox.Show("Could not start launcher: " + ex.Message, "Claudia Securities Experimental", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
`;

  const tmpDir = mkdtempSync(join(tmpdir(), "claudia-pin-"));
  const csFile = join(tmpDir, "Launcher.cs");
  try {
    writeFileSync(csFile, csSource, "utf8");
    const compile = spawnSync(
      cscPath,
      [
        "/nologo",
        "/target:winexe",
        "/optimize+",
        `/win32icon:${iconPath}`,
        `/out:${pinnedExe}`,
        "/r:System.Windows.Forms.dll",
        csFile,
      ],
      { stdio: "inherit" },
    );
    if (compile.status !== 0) {
      console.error("Failed to compile Claudia-Securities-Experimental.exe.");
      process.exit(compile.status ?? 1);
    }
    console.log(`Compiled permanent launcher: ${pinnedExe}`);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // Update the Start Menu shortcut so pinning from Start Menu uses the permanent launcher.
  if (process.env.APPDATA) {
    const shortcutPath = join(
      process.env.APPDATA,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Claudia Securities Experimental.lnk",
    );
    const psEscape = (s) => s.replace(/'/g, "''");
    const psScript =
      `$ws = New-Object -ComObject WScript.Shell; ` +
      `$sc = $ws.CreateShortcut('${psEscape(shortcutPath)}'); ` +
      `$sc.TargetPath = '${psEscape(pinnedExe)}'; ` +
      `$sc.WorkingDirectory = '${psEscape(installDir)}'; ` +
      `$sc.IconLocation = '${psEscape(iconPath)},0'; ` +
      `$sc.Description = 'Claudia Securities Experimental (auto-updating launcher)'; ` +
      `$sc.Save()`;
    const scRes = spawnSync("powershell.exe", ["-NoProfile", "-Command", psScript], { stdio: "inherit" });
    if (scRes.status === 0) {
      console.log(`Updated Start Menu shortcut: ${shortcutPath}`);
    } else {
      console.warn("Could not update Start Menu shortcut. You can pin the executable directly.");
    }
  }
} else {
  console.log(`Launcher config ready. Run: node "${launcherScript}"`);
}

if (!skipBuild) {
  const buildRes = spawnSync(process.execPath, [launcherScript, "--build-only"], {
    cwd: root,
    stdio: "inherit",
  });
  if (buildRes.status !== 0) process.exit(buildRes.status ?? 1);
}

console.log("\nPermanent pinnable executable ready:");
console.log(`  ${process.platform === "win32" ? pinnedExe : launcherScript}`);
console.log("Right-click it and choose 'Pin to taskbar' (or pin Claudia Securities Experimental from the Start Menu).");
