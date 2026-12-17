function Assert-JobTap([string[]]$Lines) {
    foreach ($field in 'tests 6','pass 6','fail 0','cancelled 0','skipped 0','todo 0') {
        $key = $field.Split(' ')[0]
        $matchesFound = @($Lines | Where-Object { $_ -like "# $key *" })
        if ($matchesFound.Count -ne 1 -or $matchesFound[0] -cne "# $field") { throw "Expected TAP $field" }
    }
}

function Assert-DesktopEvidence($Record, [bool]$History) {
    if ($Record.mode -ne 'packaged' -or !($Record.restart -is [bool] -and $Record.restart) -or
        $Record.history -isnot [bool] -or $Record.history -ne $History -or
        ($History -and !($Record.rollbackFromOfflineSnapshot -is [bool] -and $Record.rollbackFromOfflineSnapshot)) -or
        @($Record.netChecks).Count -ne 2) { throw 'Missing desktop evidence' }
    foreach ($check in $Record.netChecks) {
        if ($check.control -ne 'blocked loopback request visible' -or ($check.events -isnot [int] -and $check.events -isnot [long]) -or $check.events -lt 1 -or
            ($check.externalURLs -isnot [int] -and $check.externalURLs -isnot [long]) -or $check.externalURLs -lt 0 -or
            $check.t3 -isnot [bool] -or $check.t3 -or $check.controlSeen -isnot [bool] -or !$check.controlSeen) { throw 'Renderer observation failed' }
    }
}

function Get-PayloadHashes([string]$Directory, [string]$Relative = '') {
    $folder = Get-Item -LiteralPath $Directory -Force
    if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked directory' }
    foreach ($file in Get-ChildItem -LiteralPath $Directory -Force) {
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked file or directory' }
        $name = $Relative + $file.Name
        if ($file.PSIsContainer) {
            Get-PayloadHashes $file.FullName ($name + '/')
        } else {
            $digest = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            "$digest  $name"
        }
    }
}

function Confirm-InstalledPayload($Manifest, $Installer, $InstalledExe, $Reference, $Archive, $Asar, $Job) {
    $rows = @($Manifest | Where-Object { $_.arch -eq 'x64' })
    $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $Installer).Hash
    if ($rows.Count -ne 1 -or !$Job -or $rows[0].installer -ne $sha -or
        $rows[0].portable -ne $Archive -or $rows[0].asar -ne $Asar -or
        $rows[0].job -ne $Job) { throw 'Installer manifest mismatch' }
    $exe = Get-Item -LiteralPath $InstalledExe -Force
    if ($exe.Name -cne 'th2code.exe' -or $exe.PSIsContainer) { throw 'Expected th2code.exe' }
    $expected = @(Get-PayloadHashes $Reference)
    $actual = @(Get-PayloadHashes $exe.DirectoryName | Where-Object { $_ -cnotmatch '^[A-F0-9]{64}  Uninstall th2code\.exe$' })
    if (!$expected.Count -or $expected.Count -ne $rows[0].identicalFiles -or
        $expected.Count -ne $actual.Count -or (Compare-Object $expected $actual -CaseSensitive)) {
        throw 'Installed payload mismatch'
    }
    return $sha
}
