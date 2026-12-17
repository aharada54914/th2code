param([Parameter(Mandatory=$true)][string]$Zip, [ValidatePattern('^[0-9a-f]{7,40}$')][string]$Build,
    [string]$Installer, [string]$InstalledExe, [switch]$A15Arm64,
    [switch]$A17Intel, [switch]$PhysicalPcObserved,
    [ValidateSet('unobserved','no-prompt-observed','warning-observed','blocked')][string]$SmartScreenObservation = 'unobserved')
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows required' }
. "$PSScriptRoot/windows-evidence.ps1"
. "$PSScriptRoot/windows-portable.ps1"
if (([bool]$Installer -ne [bool]$InstalledExe) -or ($Installer -and !$Build)) { throw 'Specify Installer, InstalledExe and Build together' }
$arch = 'x64'
if ($A15Arm64) {
    if (!$Build -or $Installer -or $InstalledExe) { throw 'A15 ARM64 requires a Build and portable ZIP only' }
    $arch = 'arm64'
}
$mode = 'portable'
$installerHash = $null
$job = $null
$jobTests = 0
if ($Installer) {
    $Installer = (Resolve-Path -LiteralPath $Installer).Path
    $InstalledExe = (Resolve-Path -LiteralPath $InstalledExe).Path
}
$inputPath = (Resolve-Path -LiteralPath $Zip).Path
$root = Split-Path $PSScriptRoot -Parent
$report = & "$PSScriptRoot/windows-probe.ps1" | ConvertFrom-Json
if (!$report.interactiveProcess) { throw 'Use a desktop session for the GUI test' }
$osArch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
$psArch = [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString()
if (!(Test-Path "$root/node_modules/playwright/package.json")) { throw 'Local Playwright required' }
$nodeInfo = & node -p 'JSON.stringify({platform:process.platform,arch:process.arch,major:parseInt(process.versions.node)})'
if ($LASTEXITCODE -ne 0 -or @($nodeInfo).Count -ne 1) { throw 'Cannot identify Node' }
$nodeInfo = $nodeInfo | ConvertFrom-Json
Assert-WindowsNativeHost $arch $report $osArch $psArch $nodeInfo
if ($A17Intel) {
    Assert-A17Host $report $arch $Build $Installer $InstalledExe ([bool]$PhysicalPcObserved)
    # electron-builder UUIDv5 for local.th2code.desktop, per-user NSIS installation.
    $registered = Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\565b9845-9a80-58ee-90d7-17189ebebc05' -Name InstallLocation
    Assert-A17Install (Split-Path -Parent $InstalledExe) $registered
}
$portable = Get-WindowsPortableEvidence "$root/artifacts/verification" $Build $inputPath $arch
$hash = $portable.archive
$asar = $portable.asar.ToUpperInvariant()
if ($portable.job) { $job = $portable.job.ToUpperInvariant() }
if ($Installer -and !$job) { throw 'Missing job digest' }
$run = Join-Path $env:TEMP ('th2-' + [guid]::NewGuid().ToString('N'))
$dest = Join-Path $run (([string][char]0x691c) + [char]0x8a3c + " $arch")
$prev = $env:TH2_BINARY
New-Item -Type Directory -Path "$run/artifacts/verification" | Out-Null
Push-Location $run
try {
    Expand-Archive -LiteralPath $inputPath -DestinationPath $dest
    Assert-WindowsPortablePayload $portable $dest
    Copy-Item -Recurse -LiteralPath "$root/fixture" -Destination "$run/fixture"
    $env:TH2_BINARY = Join-Path $dest 'th2code.exe'
    if ($job) {
        if ($Installer) {
            $manifest = Get-Content "$($portable.directory)/nsis.json" -Raw | ConvertFrom-Json
            $installerHash = Confirm-InstalledPayload $manifest $Installer $InstalledExe $dest $hash $asar $job
            $env:TH2_BINARY = $InstalledExe
            $mode = 'installed-path'
        }
        & node --test --test-reporter=tap "$root/test/windows-job.test.ts" > 'artifacts/verification/jobs.txt'
        if ($LASTEXITCODE -ne 0) { throw 'Windows job test failed' }
        Assert-JobTap (Get-Content 'artifacts/verification/jobs.txt')
        $jobTests = 6
    }
    $report | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 'artifacts/verification/windows.json'
    & node "$PSScriptRoot/windows-cold.mjs" $arch $asar
    if ($LASTEXITCODE -ne 0) { throw 'Cold start test failed' }
    $cold = Get-Content 'artifacts/verification/cold.json' -Raw | ConvertFrom-Json
    if ($cold.arch -cne $arch -or $cold.asar -cne $asar -or $cold.sameFile -ne $true -or
        $cold.first.dbBeforeLaunch -ne $false -or $cold.restart.dbBeforeLaunch -ne $true) {
        throw 'Cold start evidence mismatch'
    }
    & node "$PSScriptRoot/smoke.mjs" packaged
    if ($LASTEXITCODE -ne 0) { throw 'Desktop test failed' }
    $check = Get-Content 'artifacts/verification/packaged.json' -Raw | ConvertFrom-Json
    Assert-DesktopEvidence $check $false
    & node "$PSScriptRoot/smoke.mjs" packaged --history
    if ($LASTEXITCODE -ne 0) { throw 'Migration test failed' }
    $migration = Get-Content 'artifacts/verification/history.json' -Raw | ConvertFrom-Json
    Assert-DesktopEvidence $migration $true
    $coverage = Get-WindowsPathCoverage $dest $env:TH2_BINARY $mode
    $a17 = if ($A17Intel) {
        [ordered]@{status='BLOCKED';physicalPcOperatorObserved=[bool]$PhysicalPcObserved;physicalProof='requires independent review';registeredInstall=$true;installerRun='not observed by harness';shortcutLaunch='not tested'}
    } else { $null }
    $result = [ordered]@{a17=$a17;pathCoverage=$coverage;smartScreenOperatorObservation=$SmartScreenObservation;mode=$mode;arch=$arch;a15Arm64=[bool]$A15Arm64;osArch=$osArch;psArch=$psArch;node=$nodeInfo;build=$Build;archive=$hash;installer=$installerHash;asar=$asar;job=$job;jobTests=$jobTests;cold=$cold;desktop=$check;history=$migration;host=$report} | ConvertTo-Json -Depth 7 -Compress
    $result | Set-Content -Encoding UTF8 'artifacts/verification/result.json'
    $result
} finally {
    Pop-Location
    $env:TH2_BINARY = $prev
    Write-Output "Evidence: $run/artifacts/verification"
    if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
}
