# Run with Windows PowerShell after npm run build:tauri.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows required' }
$exe = Join-Path (Split-Path $PSScriptRoot -Parent) 'release\tauri\th2code.exe'
if (![IO.File]::Exists($exe)) { throw "Missing $exe" }

Add-Type -AssemblyName System.Drawing
if (!('Th2WindowSmoke' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class Th2WindowSmoke {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp,
                                            uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp);

    public static IntPtr Find(uint pid) {
        IntPtr hwnd = IntPtr.Zero;
        while ((hwnd = FindWindowEx(IntPtr.Zero, hwnd, "Tauri Window", null)) != IntPtr.Zero) {
            uint owner;
            if (GetWindowThreadProcessId(hwnd, out owner) != 0 && owner == pid) return hwnd;
        }
        return IntPtr.Zero;
    }

    public static IntPtr Icon(IntPtr hwnd, int kind) {
        IntPtr icon;
        if (SendMessageTimeout(hwnd, 0x7f, (IntPtr)kind, IntPtr.Zero, 2, 3000, out icon) == IntPtr.Zero
            || icon == IntPtr.Zero) throw new Exception("WM_GETICON failed for kind " + kind);
        return icon;
    }
}
'@
}

# Do not let the single-instance plugin focus an existing user's window.
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
if (Get-Process -Name th2code -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }) {
    throw 'Close the existing TH2code instance before running this test.'
}
$mutex = $null
if ([Threading.Mutex]::TryOpenExisting('local.th2code.desktop-sim', [ref]$mutex)) {
    $mutex.Dispose()
    throw 'The TH2code single-instance mutex is already held.'
}

$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('th2-window-' + [guid]::NewGuid().ToString('N'))
$app = $null
$null = New-Item -ItemType Directory -Path $profileDir
try {
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    $start.UseShellExecute = $false
    $start.WorkingDirectory = Split-Path $exe -Parent
    # Set only the child's environment. The caller's profile is never changed.
    $start.EnvironmentVariables['TH2_BENCH_DIR'] = $profileDir
    $app = [Diagnostics.Process]::Start($start)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($app.HasExited) { throw "Exited before ready ($($app.ExitCode))" }
        if ($timer.ElapsedMilliseconds -ge 45000) { throw 'Timed out waiting for ready and window' }
        Start-Sleep -Milliseconds 100
        $hwnd = [Th2WindowSmoke]::Find($app.Id)
    } until ($hwnd -ne [IntPtr]::Zero -and [IO.File]::Exists("$profileDir\ready"))

    $title = [Text.StringBuilder]::new(256)
    $null = [Th2WindowSmoke]::GetWindowText($hwnd, $title, $title.Capacity)
    if ($title.ToString() -cne 'TH2code') { throw "Unexpected title: $title" }

    $dpi = [Th2WindowSmoke]::SetThreadDpiAwarenessContext([Th2WindowSmoke]::GetWindowDpiAwarenessContext($hwnd))
    if ($dpi -eq [IntPtr]::Zero) { throw 'Could not match the window DPI context' }
    try {
        foreach ($kind in 0, 1) {
            $metric = if ($kind -eq 0) { 49 } else { 11 } # SM_CXSMICON / SM_CXICON
            $width = [Th2WindowSmoke]::GetSystemMetrics($metric)
            $height = [Th2WindowSmoke]::GetSystemMetrics($metric + 1)
            # Icon.FromHandle borrows the window's HICON. Never call DestroyIcon on it.
            $icon = [Drawing.Icon]::FromHandle([Th2WindowSmoke]::Icon($hwnd, $kind))
            try {
                if ($icon.Width -ne $width -or $icon.Height -ne $height) {
                    throw "Icon $kind is $($icon.Width)x$($icon.Height), expected $($width)x$height"
                }
                Write-Output "WM_GETICON kind=$kind $($width)x$height"
            } finally { $icon.Dispose() }
        }
    } finally { $null = [Th2WindowSmoke]::SetThreadDpiAwarenessContext($dpi) }

    if ($app.HasExited -or [Th2WindowSmoke]::Find($app.Id) -ne $hwnd) { throw 'Window disappeared before WM_CLOSE' }
    $timer.Restart()
    if (![Th2WindowSmoke]::PostMessage($hwnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'WM_CLOSE failed' }
    if (!$app.WaitForExit(15000)) { throw 'TH2code still running 15 seconds after WM_CLOSE' }
    if ($app.ExitCode -ne 0) { throw "TH2code exited with code $($app.ExitCode)" }
    $elapsed = $timer.ElapsedMilliseconds
} finally {
    if ($app) {
        if (!$app.HasExited) { $app.Kill(); $null = $app.WaitForExit(5000) }
        $app.Dispose()
    }
    # WebView2 may release its profile just after the application exits.
    for ($i = 0; [IO.Directory]::Exists($profileDir); $i++) {
        try { Remove-Item -LiteralPath $profileDir -Recurse -Force }
        catch { if ($i -ge 24) { throw }; Start-Sleep -Milliseconds 200 }
    }
}
Write-Output "PASS TH2code ready, title, both icons, WM_CLOSE exit=0 in $elapsed ms"
