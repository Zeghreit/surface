' Surface launcher for the desktop shortcut.
' Starts the local server hidden (a second copy simply exits if port 8768 is
' already taken by a running Surface), then opens the editor in the browser.
Option Explicit

Dim fso, shell, root, url
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
url = "http://127.0.0.1:8768/"
shell.CurrentDirectory = root

On Error Resume Next
shell.Run "cmd /c py server.py --no-browser", 0, False
Err.Clear
On Error GoTo 0

WScript.Sleep 1200
shell.Run url, 1, False
