' 鱼鱼猫直播场控机器人 + 切片雷达 —— 一键启动（后台无窗口）
' 已经起过的不会重复起；启动完自动打开场控面板
Option Explicit
Dim sh, fso, base, logFile, chk

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = base
logFile = base & "\proxy-run.log"

' 1) 场控代理（端口 9960）
chk = ""
On Error Resume Next
chk = sh.Exec("cmd /c netstat -ano | findstr "":9960 "" | findstr LISTENING").StdOut.ReadAll
On Error GoTo 0
If InStr(chk, "LISTENING") = 0 Then
    sh.Run "cmd /c node proxy-fix.js >> """ & logFile & """ 2>&1", 0, False
End If

' 2) 切片雷达（端口 9961）
chk = ""
On Error Resume Next
chk = sh.Exec("cmd /c netstat -ano | findstr "":9961 "" | findstr LISTENING").StdOut.ReadAll
On Error GoTo 0
If InStr(chk, "LISTENING") = 0 Then
    sh.Run "cmd /c node """ & base & "\clipboard\clip-watch.js"" >> """ & base & "\clipboard\radar-run.log"" 2>&1", 0, False
End If

WScript.Sleep 6000
sh.Run "http://localhost:9960/dashboard", 1, False
