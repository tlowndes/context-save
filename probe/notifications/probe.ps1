# Quiet Screen, step 1: notification probe.
#
# Read only unless you add -TestFocusSession. It edits no settings or registry
# values. It reads what Windows exposes and writes a text report to your Desktop.
# -TestFocusSession also tries to start a focus session for about 3 seconds.
#
# Run in Windows PowerShell (not as administrator):
#   powershell -ExecutionPolicy Bypass -File .\probe.ps1
#   Add -ShowTestToast to also pop one test notification.

param(
    [switch]$ShowTestToast,
    [switch]$TestFocusSession
)

$ErrorActionPreference = 'Continue'
$report = New-Object System.Collections.Generic.List[string]

function Add-Line([string]$text) {
    $report.Add($text)
    Write-Host $text
}

function Add-Section([string]$title) {
    Add-Line ''
    Add-Line "== $title =="
}

Add-Line "Quiet Screen notification probe"
Add-Line ("Run at: " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))

# 0. Machine
Add-Section '0. This PC'
try {
    $os = Get-CimInstance Win32_OperatingSystem
    Add-Line ("Windows: " + $os.Caption + " build " + $os.BuildNumber)
} catch {
    Add-Line ("Could not read Windows version: " + $_.Exception.Message)
}
Add-Line ("PowerShell: " + $PSVersionTable.PSVersion)

# 1. Quiet hours / Do Not Disturb state, from the registry (read only).
#    Windows stores these as binary blobs. We only report whether the keys
#    exist and when they last changed, not what is inside them.
#    Version 2: searches all of CloudStore and Notifications, and matches
#    more names (quiet, focus, dnd, nocturne, donotdisturb).
Add-Section '1. Quiet hours / Do Not Disturb keys (read only)'
$roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\CloudStore',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications'
)
$found = 0
$scanned = 0
foreach ($root in $roots) {
    if (-not (Test-Path $root)) {
        Add-Line ("Missing: " + $root)
        continue
    }
    try {
        $all = Get-ChildItem -Path $root -Recurse -ErrorAction SilentlyContinue
        $scanned += @($all).Count
        $keys = $all | Where-Object { $_.PSChildName -match 'quiet|focus|nocturne|donotdisturb|dnd' }
        foreach ($k in $keys) {
            $found++
            $dataLength = 0
            try {
                $data = (Get-ItemProperty -Path $k.PSPath -Name Data -ErrorAction Stop).Data
                if ($data) { $dataLength = $data.Length }
            } catch { }
            Add-Line ("Found: " + $k.Name + " (Data bytes: " + $dataLength + ")")
        }
    } catch {
        Add-Line ("Could not search " + $root + ": " + $_.Exception.Message)
    }
}
Add-Line ("Keys scanned: " + $scanned)
if ($found -eq 0) { Add-Line "No quiet hours or focus keys found under CloudStore or Notifications." }

# 2. Official toast setting for this app (read only).
#    NotificationSetting says whether Windows lets PowerShell show toasts.
#    Version 2: prints the raw number too, since the name printed blank last time.
Add-Section '2. Toast setting for Windows PowerShell (read only)'
try {
    [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid)
    $setting = $notifier.Setting
    if ($null -eq $setting) {
        Add-Line "ToastNotifier.Setting: (null)"
    } else {
        Add-Line ("ToastNotifier.Setting name: " + $setting.ToString())
        Add-Line ("ToastNotifier.Setting number: " + [int]$setting)
    }
} catch {
    Add-Line ("Could not read ToastNotifier.Setting: " + $_.Exception.Message)
}

# 3. Is there a focus session API in this Windows build? (read only)
#    Windows keeps WinRT metadata (.winmd) files. We search them for the
#    name and print the exact names found. A match means the type exists,
#    not that an ordinary app may use it.
Add-Section '3. Focus session names in WinRT metadata (read only)'
try {
    $winmdDir = Join-Path $env:SystemRoot 'System32\WinMetadata'
    $files = Get-ChildItem -Path $winmdDir -Filter '*.winmd' -ErrorAction Stop
    $names = New-Object System.Collections.Generic.SortedSet[string]
    foreach ($f in $files) {
        $text = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($f.FullName))
        foreach ($m in [regex]::Matches($text, 'Focus[A-Za-z]{3,40}')) {
            [void]$names.Add($m.Value + '  (in ' + $f.Name + ')')
        }
    }
    if ($names.Count -gt 0) {
        foreach ($n in $names) { Add-Line ("Name: " + $n) }
    } else {
        Add-Line "No names starting with Focus found in WinRT metadata."
    }
} catch {
    Add-Line ("Could not search WinMetadata: " + $_.Exception.Message)
}

# 4. Optional: pop one test toast (only with -ShowTestToast).
#    Use it to check focus session and Do Not Disturb by hand (see README).
if ($ShowTestToast) {
    Add-Section '4. Test toast (you asked for it)'
    try {
        [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
        [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
        $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
        $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Quiet Screen probe</text><text>If you can read this, a normal toast showed.</text></binding></visual></toast>')
        $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
        $aumid = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
        Add-Line "Test toast sent. Did it appear on screen? Note yes or no in the README table."
    } catch {
        Add-Line ("Test toast failed: " + $_.Exception.Message)
    }
}

# 5. Focus session manager: look only (read only).
#    Finds the type and lists its static members. It does NOT call any of
#    them, so nothing is turned on or off. Next step decides whether to call.
Add-Section '5. Focus session manager, look only (read only)'
$candidates = @(
    'Windows.UI.FocusSessionManager',
    'Windows.UI.Shell.FocusSessionManager',
    'Windows.UI.Core.FocusSessionManager',
    'Windows.UI.FocusSessionManagerStatics'
)
$foundType = $null
foreach ($name in $candidates) {
    try {
        $t = [Type]::GetType("$name, Windows, ContentType=WindowsRuntime")
        if ($t) {
            Add-Line ("Type found: " + $name)
            $foundType = $t
            break
        } else {
            Add-Line ("Not found: " + $name)
        }
    } catch {
        Add-Line ("Could not look up " + $name + ": " + $_.Exception.Message)
    }
}
if ($foundType) {
    try {
        $members = $foundType | Get-Member -Static -ErrorAction Stop | ForEach-Object { $_.Name + ' (' + $_.MemberType + ')' }
        Add-Line ("Static members: " + (($members | Select-Object -Unique) -join ', '))
    } catch {
        Add-Line ("Could not list static members: " + $_.Exception.Message)
    }
    # Read the IsSupported property only. It says whether this Windows build
    # supports focus sessions. It does not start one. GetDefault is NOT called.
    try {
        $supported = $foundType::IsSupported
        Add-Line ("FocusSessionManager.IsSupported: " + $supported)
    } catch {
        Add-Line ("Could not read IsSupported: " + $_.Exception.Message)
    }
} else {
    Add-Line "No focus session manager type found under these names. The name appears in the metadata, so the namespace may differ."
}

# 6. Focus session test. OFF unless you pass -TestFocusSession.
#    Starts a focus session for about 3 seconds, then ends it in a finally
#    block, so it ends even if something errors. Only zero-argument methods
#    with start/end names are called. If none match, nothing is started.
if ($TestFocusSession) {
    Add-Section '6. Focus session test (you asked for it)'
    if (-not $foundType) {
        Add-Line "Skipped: no focus session manager type was found."
    } else {
        $mgr = $null
        try {
            $mgr = $foundType::GetDefault()
            Add-Line ("GetDefault returned: " + $mgr.GetType().FullName)
        } catch {
            Add-Line ("GetDefault failed: " + $_.Exception.Message)
        }
        if ($mgr) {
            try {
                $sigs = $mgr | Get-Member -MemberType Method -ErrorAction Stop | Where-Object { $_.Name -notin 'Equals','GetHashCode','GetType','ToString' }
                foreach ($s in $sigs) { Add-Line ("Method: " + $s.Definition) }
                $startName = $sigs | Where-Object { $_.Name -match 'Start|Begin' -and $_.Definition -match '\(\)' } | Select-Object -First 1
                $endName   = $sigs | Where-Object { $_.Name -match 'Deactivate|End|Stop' -and $_.Definition -match '\(\)' } | Select-Object -First 1
                if (-not $startName -or -not $endName) {
                    Add-Line "No zero-argument start and end methods matched, so nothing was started. Send this section back and I'll adjust."
                } else {
                    $started = $false
                    try {
                        $startM = $startName.Name
                        $null = $mgr.$startM()
                        $started = $true
                        Add-Line ("Started with " + $startM + "()")
                        Start-Sleep -Seconds 3
                    } catch {
                        Add-Line ("Start failed: " + $_.Exception.Message)
                    } finally {
                        if ($started) {
                            try {
                                $endM = $endName.Name
                                $null = $mgr.$endM()
                                Add-Line ("Ended with " + $endM + "()")
                            } catch {
                                Add-Line ("End failed, check Focus in Action Center: " + $_.Exception.Message)
                            }
                        }
                    }
                }
            } catch {
                Add-Line ("Could not list or run methods: " + $_.Exception.Message)
            }
        }
    }
}

# Save the report to the Desktop.
$desktop = [Environment]::GetFolderPath('Desktop')
$file = Join-Path $desktop 'quiet-screen-notification-probe.txt'
$report | Set-Content -Path $file -Encoding UTF8
Add-Line ''
Add-Line ("Report saved to: " + $file)
