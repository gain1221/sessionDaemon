' sessionDae.vbs — 无控制台窗口启动 sessionDae 桌面外壳（Node 启动器 + Edge 应用模式窗口）
' 用法：双击本文件，或由桌面快捷方式指向本文件（图标见 desktop\assets\icon.ico）。
Option Explicit
Dim fso, shell, here, nodeExe, launcher, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
launcher = fso.BuildPath(here, "launcher.mjs")
nodeExe = "node"
If fso.FileExists(fso.BuildPath(here, "..\runtime\node.exe")) Then nodeExe = fso.BuildPath(here, "..\runtime\node.exe")
cmd = """" & nodeExe & """ """ & launcher & """"
shell.Run cmd, 0, False
