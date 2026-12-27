// sessionDae/desktop/win/Common.cs
// 安装/卸载/启动三个小 exe 共用的辅助代码（C# 5 语法，.NET Framework 4.x 自带 csc 可编译）。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace SessionDaeSetup
{
    internal static class Common
    {
        public const string AppName = "sessionDae";

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);

        public static string ExeDir()
        {
            return Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        }

        public static string DefaultInstallDir()
        {
            return Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"), AppName);
        }

        public static void BroadcastEnvChange()
        {
            try
            {
                UIntPtr result;
                SendMessageTimeout(new IntPtr(0xffff), 0x001A, UIntPtr.Zero, "Environment", 2, 3000, out result);
            }
            catch { }
        }

        /** 通过 WScript.Shell COM（反射晚绑定）创建 .lnk 快捷方式。 */
        public static void CreateShortcut(string lnkPath, string target, string args, string workDir, string iconPath, string description)
        {
            string dir = Path.GetDirectoryName(lnkPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new Exception("无法创建快捷方式（WScript.Shell 不可用）");
            object shell = Activator.CreateInstance(shellType);
            object sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            Type scType = sc.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
            if (!string.IsNullOrEmpty(args)) scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
            if (!string.IsNullOrEmpty(workDir)) scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
            if (!string.IsNullOrEmpty(iconPath)) scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { iconPath });
            if (!string.IsNullOrEmpty(description)) scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { description });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
        }

        private static string FindPathValueName(RegistryKey key)
        {
            foreach (string n in key.GetValueNames())
            {
                if (string.Equals(n, "Path", StringComparison.OrdinalIgnoreCase)) return n;
            }
            return null;
        }

        /** 把 dir 追加到当前用户 PATH（保留原值类型/大小写与 %VAR% 写法、幂等去重）。返回 added / exists / ""。 */
        public static string AddUserPath(string dir, string regKeyName)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(regKeyName, true))
                {
                    if (key == null) return "";
                    string valueName = FindPathValueName(key);
                    RegistryValueKind kind = RegistryValueKind.ExpandString;
                    string raw = "";
                    if (valueName != null)
                    {
                        object v = key.GetValue(valueName, "", RegistryValueOptions.DoNotExpandEnvironmentNames);
                        raw = v == null ? "" : v.ToString();
                        kind = key.GetValueKind(valueName);
                    }
                    List<string> parts = new List<string>();
                    if (!string.IsNullOrEmpty(raw))
                    {
                        foreach (string p in raw.Split(';')) if (p.Length > 0) parts.Add(p);
                    }
                    foreach (string p in parts)
                    {
                        if (string.Equals(p.Trim(), dir, StringComparison.OrdinalIgnoreCase)) return "exists";
                    }
                    parts.Add(dir);
                    key.SetValue(valueName != null ? valueName : "Path", string.Join(";", parts.ToArray()), kind);
                    BroadcastEnvChange();
                    return "added";
                }
            }
            catch { return ""; }
        }

        /** 从当前用户 PATH 移除 dir（保留原值类型/大小写）。 */
        public static bool RemoveUserPath(string dir, string regKeyName)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(regKeyName, true))
                {
                    if (key == null) return false;
                    string valueName = FindPathValueName(key);
                    if (valueName == null) return false;
                    object v = key.GetValue(valueName, "", RegistryValueOptions.DoNotExpandEnvironmentNames);
                    string raw = v == null ? "" : v.ToString();
                    RegistryValueKind kind = key.GetValueKind(valueName);
                    List<string> parts = new List<string>();
                    bool changed = false;
                    if (!string.IsNullOrEmpty(raw))
                    {
                        foreach (string p in raw.Split(';'))
                        {
                            if (p.Length == 0) continue;
                            if (string.Equals(p.Trim(), dir, StringComparison.OrdinalIgnoreCase)) { changed = true; continue; }
                            parts.Add(p);
                        }
                    }
                    if (!changed) return false;
                    key.SetValue(valueName, string.Join(";", parts.ToArray()), kind);
                    BroadcastEnvChange();
                    return true;
                }
            }
            catch { return false; }
        }

        /** 递归复制目录；topLevel 时跳过 logs/、install.exe 与顶层 .lnk 快捷方式。 */
        public static void CopyDirectory(string sourceDir, string destDir, bool topLevel)
        {
            Directory.CreateDirectory(destDir);
            foreach (string dir in Directory.GetDirectories(sourceDir))
            {
                string name = Path.GetFileName(dir);
                if (topLevel && string.Equals(name, "logs", StringComparison.OrdinalIgnoreCase)) continue;
                CopyDirectory(dir, Path.Combine(destDir, name), false);
            }
            foreach (string file in Directory.GetFiles(sourceDir))
            {
                string name = Path.GetFileName(file);
                if (topLevel && (string.Equals(name, "install.exe", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))) continue;
                File.Copy(file, Path.Combine(destDir, name), true);
            }
        }

        /** 结束可执行文件位于 dir 下的所有进程（跳过自身），用于卸载前释放文件锁。 */
        public static void KillProcessesUnder(string dir)
        {
            string prefix = Path.GetFullPath(dir).TrimEnd('\\') + "\\";
            int self = Process.GetCurrentProcess().Id;
            foreach (Process p in Process.GetProcesses())
            {
                try
                {
                    if (p.Id == self) continue;
                    string path = p.MainModule.FileName;
                    if (path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        p.WaitForExit(2000);
                    }
                }
                catch { }
            }
        }
    }
}
