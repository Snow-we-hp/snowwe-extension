' Runs the Snow-we auto-update with no window at all.
' powershell -WindowStyle Hidden still flashes a console for a moment.
' Task Scheduler calls this file with wscript.exe (0 = hidden, True = wait until done).
' Keep this file ASCII only: wscript reads it in the system code page.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & dir & "\auto-update.ps1""", 0, True
