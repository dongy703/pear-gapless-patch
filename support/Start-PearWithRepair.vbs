Option Explicit

Dim shell, files, folder, powershell, entryPoint, command, i
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
folder = files.GetParentFolderName(WScript.ScriptFullName)
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
If WScript.Arguments.Count < 1 Then WScript.Quit 2
entryPoint = WScript.Arguments(0)
If entryPoint <> "Desktop" And entryPoint <> "Search" Then WScript.Quit 2

command = Quote(powershell) & " -NoProfile -NonInteractive -WindowStyle Hidden -File " & _
    Quote(folder & "\Start-PearWithRepair.ps1") & " -EntryPoint " & entryPoint
For i = 1 To WScript.Arguments.Count - 1
    If WScript.Arguments(i) = "--updated" Then
        command = command & " -Updated"
        Exit For
    End If
Next
shell.Run command, 0, False

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
