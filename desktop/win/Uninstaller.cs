// sessionDae/desktop/win/Uninstaller.cs
// uninstall.exe：结束安装目录下的进程 → 删除桌面/开始菜单快捷方式 → 从用户 PATH 移除 <安装目录>\cli →
// 通过延时 cmd rmdir 删除安装目录（含自身）。用户数据 ~/.sessionDae 保留。
// 测试用可选参数：--dir <d> --desktop-dir <d> --startmenu-dir <d> --reg-key <k> --no-path --no-desktop --no-startmenu --no-confirm --silent

using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;

namespace SessionDaeSetup
{
    internal static class UninstallerMain
    {
        [STAThread]
        private static void Main(string[] args)
        {
            string installDir = Common.ExeDir();
            string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string regKey = "Environment";
            bool doPath = true, doDesktop = true, doStartMenu = true, confirm = true, silent = false;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                string next = i + 1 < args.Length ? args[i + 1] : null;
                if (a == "--dir" && next != null) { installDir = next; i++; }
                else if (a == "--desktop-dir" && next != null) { desktopDir = next; i++; }
                else if (a == "--startmenu-dir" && next != null) { programsDir = next; i++; }
                else if (a == "--reg-key" && next != null) { regKey = next; i++; }
                else if (a == "--no-path") doPath = false;
                else if (a == "--no-desktop") doDesktop = false;
                else if (a == "--no-startmenu") doStartMenu = false;
                else if (a == "--no-confirm") confirm = false;
                else if (a == "--silent") silent = true;
            }
            string dst = Path.GetFullPath(installDir).TrimEnd('\\');
            if (confirm && !silent)
            {
                DialogResult r = MessageBox.Show(
                    "确定要卸载 sessionDae 吗？\n\n安装目录：" + dst + "\n用户数据（~/.sessionDae）不会被删除。",
                    "卸载 sessionDae", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                if (r != DialogResult.Yes) { Environment.ExitCode = 0; return; }
            }
            try
            {
                Common.KillProcessesUnder(dst);
                System.Threading.Thread.Sleep(300);
                if (doDesktop && !string.IsNullOrEmpty(desktopDir))
                {
                    try { string p = Path.Combine(desktopDir, "sessionDae.lnk"); if (File.Exists(p)) File.Delete(p); } catch { }
                }
                if (doStartMenu && !string.IsNullOrEmpty(programsDir))
                {
                    try { string p = Path.Combine(programsDir, "sessionDae.lnk"); if (File.Exists(p)) File.Delete(p); } catch { }
                }
                if (doPath)
                {
                    try { Common.RemoveUserPath(Path.Combine(dst, "cli"), regKey); } catch { }
                }
                if (!silent)
                {
                    MessageBox.Show("卸载完成。\n\n用户数据保留在 ~/.sessionDae（如需彻底删除请手动删除该目录）。", "sessionDae 卸载", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                // 自身仍在安装目录内运行 → 用隐藏 cmd 等 2 秒后删除整个安装目录
                string comspec = Environment.GetEnvironmentVariable("ComSpec");
                if (string.IsNullOrEmpty(comspec)) comspec = "cmd.exe";
                ProcessStartInfo psi = new ProcessStartInfo(comspec, "/c ping 127.0.0.1 -n 3 >nul & rmdir /s /q \"" + dst + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
                Environment.ExitCode = 0;
            }
            catch (Exception ex)
            {
                if (!silent) MessageBox.Show("卸载失败：" + ex.Message, "sessionDae 卸载", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Environment.ExitCode = 1;
            }
        }
    }
}
