// sessionDae/desktop/win/Launcher.cs
// sessionDae.exe：应用启动器（无控制台窗口）。用包内 runtime\node.exe 运行 desktop\launcher.mjs，随后自身退出。

using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace SessionDaeSetup
{
    internal static class LauncherMain
    {
        private static string Quote(string s)
        {
            if (s == null) return "\"\"";
            return "\"" + s.Replace("\"", "\\\"") + "\"";
        }

        [STAThread]
        private static void Main(string[] args)
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string node = Path.Combine(Path.Combine(dir, "runtime"), "node.exe");
            string launcher = Path.Combine(Path.Combine(dir, "desktop"), "launcher.mjs");
            if (!File.Exists(node) || !File.Exists(launcher))
            {
                MessageBox.Show("未找到 sessionDae 运行文件（runtime\\node.exe 或 desktop\\launcher.mjs）。\n请重新运行安装程序。", "sessionDae", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = node;
            string arguments = Quote(launcher);
            if (args != null)
            {
                foreach (string a in args) arguments += " " + Quote(a);
            }
            psi.Arguments = arguments;
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            try
            {
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                MessageBox.Show("启动 sessionDae 失败：" + ex.Message, "sessionDae", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}
