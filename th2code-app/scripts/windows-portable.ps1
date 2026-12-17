# Require native CPU, OS and both processes. An emulated x64 shell cannot certify x64 hardware.
function Assert-WindowsNativeHost([ValidateSet('x64','arm64')][string]$Arch, $Report, [string]$OSArch, [string]$PSArch, $NodeInfo) {
    $processor = if ($Arch -eq 'arm64') { 'ARM64' } else { 'AMD64' }
    $machine = if ($Arch -eq 'arm64') { 12 } else { 9 }
    if ($OSArch -ne $Arch -or $PSArch -ne $Arch -or $Report.processArchitecture -ne $processor -or
        !@($Report.cpu).Count -or @($Report.cpu | Where-Object { $_.Architecture -ne $machine }).Count) {
        throw "Expected native $Arch Windows and PowerShell"
    }
    if ($NodeInfo.platform -cne 'win32' -or $NodeInfo.arch -cne $Arch -or
        ($NodeInfo.major -isnot [int] -and $NodeInfo.major -isnot [long]) -or $NodeInfo.major -lt 26) {
        throw "Expected native $Arch Windows Node 26 or newer"
    }
}

# Read exactly one evidence layout for a build. Never mix partial records.
function Get-WindowsPortableEvidence([string]$Base, [string]$Build, [string]$Zip, [ValidateSet('x64','arm64')][string]$Arch = 'x64') {
    if ($Arch -eq 'arm64' -and !$Build) { throw 'ARM64 requires build evidence' }
    $name = "th2code-win-$Arch.zip"
    $directory = $Base
    $relative = "release/$name"
    $asarPath = "$Base/asar.json"
    $current = $false
    if ($Build) {
        if ($Build -cnotmatch '\A[0-9a-f]{7,40}\z') { throw 'Invalid build' }
        $directory = "$Base/$Build"
        $relative = "release/$Build/$name"
        $asarPath = "$directory/mac/asar.json"
        if (Test-Path -LiteralPath "$directory/packages") {
            $current = $true
            $directory = "$directory/packages"
            $asarPath = "$directory/asar.json"
        }
    }
    $rows = @(Get-Content -LiteralPath "$directory/portable.sha256" -ErrorAction Stop |
        Where-Object { $_.EndsWith("  $relative", [StringComparison]::Ordinal) })
    $hash = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256 -ErrorAction Stop).Hash
    if ($rows.Count -ne 1 -or $rows[0] -ne "$hash  $relative") { throw 'Archive checksum mismatch' }
    $record = Get-Content -LiteralPath $asarPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($record -is [array] -or $record.sha256 -isnot [string] -or $record.sha256 -notmatch '\A[0-9a-f]{64}\z') {
        throw 'Invalid ASAR digest'
    }
    if ($current -and ($record.commit -isnot [string] -or $record.commit -cnotmatch "\A$Build[0-9a-f]*\z" -or $record.commit.Length -ne 40)) {
        throw 'ASAR build mismatch'
    }
    $job = $null
    if ($Build) {
        $manifest = Get-Content -LiteralPath "$directory/portable.json" -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $rows = @($manifest | Where-Object { $_.archive -eq $name })
        $entry = $rows[0]
        if ($rows.Count -ne 1 -or $entry.archive -isnot [string] -or $entry.archive -cne $name -or
            $entry.cpu -isnot [string] -or $entry.cpu -cne $Arch -or
            $entry.executable -isnot [string] -or $entry.executable -cne 'th2code.exe' -or
            $entry.asar -isnot [string] -or $entry.asar -ne $record.sha256) { throw "Invalid $Arch manifest" }
        # Old builds predate the helper. They must also lack it in the ZIP.
        if ($current -or $Arch -eq 'arm64' -or $entry.PSObject.Properties['job']) {
            if ($entry.job -isnot [string] -or $entry.job -notmatch '\A[0-9a-f]{64}\z') { throw 'Invalid job digest' }
            $job = $entry.job
        }
    }
    [pscustomobject]@{arch=$Arch; directory=$directory; archive=$hash; asar=$record.sha256; job=$job}
}

function Assert-WindowsPE([string]$Path, [ValidateSet('x64','arm64')][string]$Arch) {
    $machine = if ($Arch -eq 'arm64') { 0xaa64 } else { 0x8664 }
    $label = if ($Arch -eq 'arm64') { 'ARM64' } else { 'AMD64' }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Invalid DOS signature' }
        $reader.BaseStream.Position = 0x3c
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne $machine) { throw "Expected $label PE" }
    } finally { $reader.Dispose() }
}

function Assert-WindowsPortablePayload($Evidence, [string]$Directory) {
    Assert-WindowsPE "$Directory/th2code.exe" $Evidence.arch
    $asar = (Get-FileHash -Algorithm SHA256 -LiteralPath "$Directory/resources/app.asar" -ErrorAction Stop).Hash
    if ($asar -ne $Evidence.asar) { throw 'ASAR mismatch' }
    $path = "$Directory/resources/th2-job.exe"
    if (!$Evidence.job) {
        if (Test-Path -LiteralPath $path) { throw 'Missing job digest' }
        return
    }
    Assert-WindowsPE $path $Evidence.arch
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash -ne $Evidence.job) { throw 'Job helper mismatch' }
}

# A17 is an additional gate. A negative VM heuristic is never physical proof.
function Assert-A17Host($Report, [string]$Arch, [string]$Build, [string]$Installer, [string]$InstalledExe, [bool]$PhysicalPcObserved) {
    if ($Arch -cne 'x64' -or !$Build -or !$Installer -or !$InstalledExe) { throw 'A17 requires installed x64 build' }
    if ($Report.os -notmatch '\bWindows 11\b' -or $Report.productType -ne 1 -or
        $Report.build -notmatch '^\d{5}$' -or [int]$Report.build -lt 22000) { throw 'A17 requires Windows 11 workstation' }
    if (!$Report.cpu -or @($Report.cpu | Where-Object {
        $_.Manufacturer -cne 'GenuineIntel' -or $_.Architecture -ne 9 -or [string]::IsNullOrWhiteSpace($_.Name)
    }).Count) { throw 'A17 requires identified Intel x64 CPUs' }
    if ([string]::IsNullOrWhiteSpace($Report.model) -or [string]::IsNullOrWhiteSpace($Report.systemManufacturer) -or
        "$($Report.systemManufacturer) $($Report.model)" -match 'virtual|vmware|vbox|qemu|kvm|xen|parallels|amazon ec2|google compute|hyper-v|bhyve') {
        throw 'A17 virtual or unidentified system'
    }
    if (!$PhysicalPcObserved) { throw 'A17 requires independent physical PC observation' }
}

function Assert-A17Install([string]$Directory, [string]$RegisteredDirectory) {
    if (!$RegisteredDirectory -or $RegisteredDirectory.TrimEnd('\') -ne $Directory.TrimEnd('\') -or
        !(Test-Path -LiteralPath "$Directory/Uninstall th2code.exe" -PathType Leaf)) {
        throw 'A17 requires registered NSIS installation'
    }
}

function Get-WindowsPathCoverage([string]$Extracted, [string]$Launched, [string]$Mode) {
    # Report script ranges only. Han characters alone do not identify a language.
    $pattern = '[\u3040-\u30ff\u3400-\u9fff]'
    [ordered]@{
        extractionKanaOrHan = $Extracted -match $pattern
        launchedExeKanaOrHan = $Launched -match $pattern
        launchedFrom = $Mode
        installedExeKanaOrHan = if ($Mode -eq 'installed-path') { $Launched -match $pattern } else { $null }
        historyFixture = 'legacy database with Japanese project path'
        projectOpenedByUser = 'not tested'
        acpPathRoundTrip = 'not tested'
    }
}
