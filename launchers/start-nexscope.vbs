' NEX-SCOPE — Windows launcher (silent, runs in background).
' Started by launchers/start-nexscope.bat. Launches:
'   1. npm run start (Next.js server) in a minimized window
'   2. node scripts/scheduler-worker.js in a hidden window
'
' Both children receive SCHEDULER_WORKER_SECRET from the user's .env.local.
' If the secret is missing, the worker will refuse to start (it logs an
' error and exits 1) — that's intentional.

Option Explicit

Dim shell, fso, repoDir, envFile, envText
Dim workerSecret, baseUrl, pollSec, port
Dim serverCmd, workerCmd

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' Resolve repo dir = parent of this script's location.
repoDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

' Read .env.local if it exists, parse SCHEDULER_WORKER_SECRET + others.
envFile = repoDir & "\.env.local"
workerSecret = ""
baseUrl = "http://127.0.0.1:3000"
pollSec = "60"
port = "3000"

If fso.FileExists(envFile) Then
  Dim ts, line, eqPos, key, val
  Set ts = fso.OpenTextFile(envFile, 1)
  Do While Not ts.AtEndOfStream
    line = Trim(ts.ReadLine)
    If Len(line) > 0 And Left(line, 1) <> "#" Then
      eqPos = InStr(line, "=")
      If eqPos > 0 Then
        key = Trim(Left(line, eqPos - 1))
        val = Trim(Mid(line, eqPos + 1))
        ' Strip surrounding quotes if present.
        If Len(val) >= 2 And Left(val, 1) = """" And Right(val, 1) = """" Then
          val = Mid(val, 2, Len(val) - 2)
        End If
        Select Case key
          Case "SCHEDULER_WORKER_SECRET" workerSecret = val
          Case "NEXSCOPE_BASE_URL" baseUrl = val
          Case "POLL_INTERVAL_SEC" pollSec = val
          Case "PORT" port = val
        End Select
      End If
    End If
  Loop
  ts.Close
End If

' Also check process env (set in the .bat that launched us).
If workerSecret = "" Then
  workerSecret = shell.ExpandEnvironmentStrings("%SCHEDULER_WORKER_SECRET%")
  If workerSecret = "%SCHEDULER_WORKER_SECRET%" Then workerSecret = ""
End If

If Len(workerSecret) < 16 Then
  MsgBox "SCHEDULER_WORKER_SECRET no configurado o demasiado corto (necesita >= 16 chars)." & vbCrLf & _
         "Edite .env.local y reinicie.", vbCritical, "NEX-SCOPE Launcher"
  WScript.Quit 1
End If

' Start Next.js server (minimized cmd window).
serverCmd = "cmd /c cd /d """ & repoDir & """ && set NODE_ENV=production && set PORT=" & port & _
            " && set SCHEDULER_WORKER_SECRET=" & workerSecret & _
            " && set NEXSCOPE_BASE_URL=" & baseUrl & _
            " && set POLL_INTERVAL_SEC=" & pollSec & _
            " && set SCHEDULER_WORKER_EXTERNAL=1" & _
            " && npm run start"
shell.Run serverCmd, 7, False  ' 7 = minimized, no focus; False = don't wait

' Start scheduler worker (hidden window).
workerCmd = "cmd /c cd /d """ & repoDir & """ && set SCHEDULER_WORKER_SECRET=" & workerSecret & _
            " && set NEXSCOPE_BASE_URL=" & baseUrl & _
            " && set POLL_INTERVAL_SEC=" & pollSec & _
            " && node scripts/scheduler-worker.js"
shell.Run workerCmd, 0, False  ' 0 = hidden; False = don't wait

Set shell = Nothing
Set fso = Nothing
