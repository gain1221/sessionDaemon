// sessionDae/desktop/win/Installer.cs
// install.exe：把安装包复制到 %LOCALAPPDATA%\Programs\sessionDae，创建桌面/开始菜单/源文件夹快捷方式，
// 把 <安装目录>\cli 加入用户 PATH，然后启动 sessionDae.exe。
// 测试用可选参数：--dir <d> --source <d> --desktop-dir <d> --startmenu-dir <d> --reg-key <k> --no-path --no-desktop --no-startmenu --no-launch --silent

using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;

namespace SessionDaeSetup
{
    internal static class InstallerMain
    {
        [STAThread]
        private static void Main(string[] args)
        {
            string source = Common.ExeDir();
            string installDir = Common.DefaultInstallDir();
            string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string regKey = "Environment";
            bool doPath = true, doDesktop = true, doStartMenu = true, doLaunch = true, silent = false;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                string next = i + 1 < args.Length ? args[i + 1] : null;
                if (a == "--dir" && next != null) { installDir = next; i++; }
                else if (a == "--source" && next != null) { source = next; i++; }
                else if (a == "--desktop-dir" && next != null) { desktopDir = next; i++; }
                else if (a == "--startmenu-dir" && next != null) { programsDir = next; i++; }
                else if (a == "--reg-key" && next != null) { regKey = next; i++; }
                else if (a == "--no-path") doPath = false;
                else if (a == "--no-desktop") doDesktop = false;
                else if (a == "--no-startmenu") doStartMenu = false;
                else if (a == "--no-launch") doLaunch = false;
                else if (a == "--silent") silent = true;
            }
            try
            {
                string srcFull = Path.GetFullPath(source).TrimEnd('\\');
                string dstFull = Path.GetFullPath(installDir).TrimEnd('\\');
                if (!string.Equals(srcFull, dstFull, StringComparison.OrdinalIgnoreCase))
                {
                    if (!File.Exists(Path.Combine(srcFull, "sessionDae.exe"))) throw new Exception("安装包不完整：找不到 sessionDae.exe");
                    Common.CopyDirectory(srcFull, dstFull, true);
                }
                string appExe = Path.Combine(dstFull, "sessionDae.exe");
                if (!File.Exists(appExe)) throw new Exception("安装失败：未找到 " + appExe);
                string iconSpec = appExe + ",0";
                if (doDesktop && !string.IsNullOrEmpty(desktopDir))
                    Common.CreateShortcut(Path.Combine(desktopDir, "sessionDae.lnk"), appExe, "", dstFull, iconSpec, "sessionDae");
                if (doStartMenu && !string.IsNullOrEmpty(programsDir))
                    Common.CreateShortcut(Path.Combine(programsDir, "sessionDae.lnk"), appExe, "", dstFull, iconSpec, "sessionDae");
                // 在安装包所在文件夹放一个指向已安装 exe 的快捷方式
                try
                {
                    if (Directory.Exists(srcFull) && !string.Equals(srcFull, dstFull, StringComparison.OrdinalIgnoreCase))
                        Common.CreateShortcut(Path.Combine(srcFull, "sessionDae.lnk"), appExe, "", dstFull, iconSpec, "sessionDae");
                }
                catch { }
                if (doPath)
                {
                    try { Common.AddUserPath(Path.Combine(dstFull, "cli"), regKey); } catch { }
                }
                if (!silent)
                {
                    MessageBox.Show("安装完成！\n\n安装目录：" + dstFull + "\n已创建桌面 / 开始菜单快捷方式，并把 CLI 加入用户 PATH（新开的终端可用 sessiondae / sedae）。\n\n点击确定启动 sessionDae。", "sessionDae 安装", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                if (doLaunch)
                {
                    ProcessStartInfo psi = new ProcessStartInfo(appExe);
                    psi.WorkingDirectory = dstFull;
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                }
                Environment.ExitCode = 0;
            }
            catch (Exception ex)
            {
                if (!silent)
                {
                    MessageBox.Show("安装失败：" + ex.Message + "\n\n如果 sessionDae 正在运行，请先关闭应用窗口后重试。", "sessionDae 安装", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                Environment.ExitCode = 1;
            }
        }
    }
}
