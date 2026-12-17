# Offline, cross-platform checks only. Never launch Windows executables.
param([switch]$A17Only)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$null = [scriptblock]::Create((Get-Content -LiteralPath "$root/scripts/windows-packaged.ps1" -Raw))
. "$root/scripts/windows-portable.ps1"
function Reject($Name, $Reason, $Action) {
    try { & $Action } catch {
        if ($_.Exception.Message -ne $Reason) { throw }
        Write-Output "PASS rejected $Name"
        return
    }
    throw "Accepted $Name"
}
# A17 gates use synthetic reports only, without registry or OS changes.
$intel = @{Manufacturer='GenuineIntel';Architecture=9;Name='Intel fixture'}
$pc = @{os='Microsoft Windows 11 Pro';productType=1;build='26100';cpu=@($intel);model='Desktop';systemManufacturer='Example'}
$checkPc = { Assert-A17Host $pc x64 2a1f3bb setup.exe th2code.exe $true }
& $checkPc
Write-Output 'PASS synthetic Intel preconditions only'
Reject 'portable-only A17' 'A17 requires installed x64 build' { Assert-A17Host $pc x64 2a1f3bb '' '' $true }
Reject 'ARM64 A17' 'A17 requires installed x64 build' { Assert-A17Host $pc arm64 2a1f3bb setup.exe th2code.exe $true }
Reject 'unconfirmed physical PC' 'A17 requires independent physical PC observation' { Assert-A17Host $pc x64 2a1f3bb setup.exe th2code.exe $false }
$pc.os = 'Microsoft Windows 10 Pro'
Reject 'Windows 10' 'A17 requires Windows 11 workstation' $checkPc
$pc.os = 'Microsoft Windows 11 Pro'
$pc.productType = 3
Reject 'server' 'A17 requires Windows 11 workstation' $checkPc
$pc.productType = 1
$pc.build = '19045'
Reject 'old build' 'A17 requires Windows 11 workstation' $checkPc
$pc.build = '26100'
$pc.model = 'Virtual Machine'
Reject 'virtual model despite observation' 'A17 virtual or unidentified system' $checkPc
$pc.model = 'Desktop'
$pc.systemManufacturer = 'VMware, Inc.'
Reject 'virtual manufacturer' 'A17 virtual or unidentified system' $checkPc
$pc.systemManufacturer = ''
Reject 'unknown system' 'A17 virtual or unidentified system' $checkPc
$pc.systemManufacturer = 'Example'
$amd = @{Manufacturer='AuthenticAMD';Architecture=9;Name='AMD fixture'}
$pc.cpu = @($amd)
Reject 'AMD x64' 'A17 requires identified Intel x64 CPUs' $checkPc
$pc.cpu = @($intel,$amd)
Reject 'second CPU not Intel' 'A17 requires identified Intel x64 CPUs' $checkPc
$pc.cpu = @()
Reject 'no CPU evidence' 'A17 requires identified Intel x64 CPUs' $checkPc
$pc.cpu = @($intel)
$intel.Name = ''
Reject 'missing model' 'A17 requires identified Intel x64 CPUs' $checkPc
$dir = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
try {
    $null = New-Item -ItemType Directory -Path $dir
    Reject 'unregistered copy' 'A17 requires registered NSIS installation' { Assert-A17Install $dir '' }
    Reject 'missing uninstaller' 'A17 requires registered NSIS installation' { Assert-A17Install $dir $dir }
    $null = New-Item -ItemType File -Path "$dir/Uninstall th2code.exe"
    Reject 'different installation' 'A17 requires registered NSIS installation' { Assert-A17Install $dir "$dir/other" }
    Assert-A17Install $dir $dir
} finally { Remove-Item -LiteralPath $dir -Recurse -Force }
$jp = [string][char]0x691c + [char]0x8a3c
$coverage = Get-WindowsPathCoverage $jp 'C:\Apps\th2code.exe' installed-path
if (!$coverage.extractionKanaOrHan -or $coverage.installedExeKanaOrHan -or $coverage.launchedExeKanaOrHan) { throw 'Misattributed extraction path' }
if (!(Get-WindowsPathCoverage $jp "$jp/th2code.exe" installed-path).installedExeKanaOrHan) { throw 'Missed launch path' }
if ($null -ne (Get-WindowsPathCoverage $jp "$jp/th2code.exe" portable).installedExeKanaOrHan) { throw 'Claimed installation' }
Write-Output 'PASS synthetic path coverage, independent of extraction'
if ($A17Only) { return }
function Set-ArmMachine([string]$Path) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open)
    $reader = [IO.BinaryReader]::new($stream)
    try {
        $stream.Position = 0x3c
        $stream.Position = $reader.ReadUInt32() + 4
        $stream.WriteByte(0x64)
        $stream.WriteByte(0xaa)
    } finally { $reader.Dispose() }
}
$base = "$root/artifacts/verification"
$temp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
try {
    foreach ($build in '00a869b','2a1f3bb') {
        $zip = "$root/release/$build/th2code-win-x64.zip"
        $ev = Get-WindowsPortableEvidence $base $build $zip
        $dest = "$temp/$build/extracted"
        Expand-Archive -LiteralPath $zip -DestinationPath $dest
        Assert-WindowsPortablePayload $ev $dest
        if (!$ev.job) { throw 'Expected job digest' }
        Write-Output "PASS $build AMD64 exe and job archive=$($ev.archive) asar=$($ev.asar) job=$($ev.job)"
    }
    $armZip = "$root/release/$build/th2code-win-arm64.zip"
    $arm = Get-WindowsPortableEvidence $base $build $armZip arm64
    $armDest = "$temp/$build/arm64"
    Expand-Archive -LiteralPath $armZip -DestinationPath $armDest
    Assert-WindowsPortablePayload $arm $armDest
    if (!$arm.job -or $arm.job -eq $ev.job) { throw 'Expected separate ARM64 job digest' }
    Write-Output "PASS $build ARM64 exe and job archive=$($arm.archive) asar=$($arm.asar) job=$($arm.job)"
    Reject 'ARM64 ZIP as default' 'Archive checksum mismatch' { Get-WindowsPortableEvidence $base $build $armZip }
    Reject 'AMD64 ZIP as ARM64' 'Archive checksum mismatch' { Get-WindowsPortableEvidence $base $build $zip arm64 }
    Reject 'ARM64 payload as default' 'Expected AMD64 PE' { Assert-WindowsPortablePayload $ev $armDest }
    Reject 'AMD64 payload as ARM64' 'Expected ARM64 PE' { Assert-WindowsPortablePayload $arm $dest }
    Copy-Item "$dest/resources/th2-job.exe" "$armDest/resources/th2-job.exe" -Force
    Reject 'AMD64 helper in ARM64 payload' 'Expected ARM64 PE' { Assert-WindowsPortablePayload $arm $armDest }

    # Synthetic host reports exercise architecture gates without claiming a native run.
    $armReport = @{processArchitecture='ARM64';cpu=@(@{Architecture=12})}
    $x64Report = @{processArchitecture='AMD64';cpu=@(@{Architecture=9})}
    $armNode = @{platform='win32';arch='arm64';major=26}
    $x64Node = @{platform='win32';arch='x64';major=26}
    Assert-WindowsNativeHost arm64 $armReport Arm64 Arm64 $armNode
    Assert-WindowsNativeHost x64 $x64Report X64 X64 $x64Node
    Write-Output 'PASS synthetic native ARM64 and AMD64 reports'
    Reject 'x64 shell on ARM64' 'Expected native arm64 Windows and PowerShell' { Assert-WindowsNativeHost arm64 $armReport Arm64 X64 $armNode }
    Reject 'x64 node on ARM64' 'Expected native arm64 Windows Node 26 or newer' { Assert-WindowsNativeHost arm64 $armReport Arm64 Arm64 $x64Node }
    Reject 'ARM64 node on AMD64' 'Expected native x64 Windows Node 26 or newer' { Assert-WindowsNativeHost x64 $x64Report X64 X64 $armNode }
    Reject 'ARM64 OS for x64' 'Expected native x64 Windows and PowerShell' { Assert-WindowsNativeHost x64 $x64Report Arm64 X64 $x64Node }
    $x64Report.cpu[0].Architecture = 12
    Reject 'ARM64 CPU for x64' 'Expected native x64 Windows and PowerShell' { Assert-WindowsNativeHost x64 $x64Report X64 X64 $x64Node }
    $dir = "$temp/$build/packages"
    $null = New-Item -ItemType Directory -Path $dir
    Copy-Item -Path "$($ev.directory)/portable.*","$($ev.directory)/asar.json" -Destination $dir
    $load = { Get-WindowsPortableEvidence $temp $build $zip }
    $check = { Assert-WindowsPortablePayload $ev $dest }
    $sha = "$dir/portable.sha256"
    $line = Get-Content $sha | Where-Object { $_.EndsWith('th2code-win-x64.zip') }
    Set-Content $sha @($line,$line)
    Reject 'duplicate checksum' 'Archive checksum mismatch' $load
    Set-Content $sha ('0' * 64 + $line.Substring(64))
    Reject 'wrong checksum' 'Archive checksum mismatch' $load
    Set-Content $sha $line
    $manifest = "$dir/portable.json"
    $entry = Get-Content $manifest -Raw | ConvertFrom-Json | Where-Object { $_.archive -eq 'th2code-win-x64.zip' }
    ConvertTo-Json -InputObject @($entry,$entry) | Set-Content $manifest
    Reject 'duplicate manifest row' 'Invalid x64 manifest' $load
    foreach ($field in 'cpu','executable','asar') {
        $changed = $entry.PSObject.Copy()
        $changed.$field = 'other'
        ConvertTo-Json -InputObject @($changed) | Set-Content $manifest
        Reject "wrong manifest $field" 'Invalid x64 manifest' $load
    }
    $entry.PSObject.Properties.Remove('job')
    ConvertTo-Json -InputObject @($entry) | Set-Content $manifest
    Reject 'omitted job' 'Invalid job digest' $load
    Copy-Item "$($ev.directory)/portable.json" -Destination $manifest -Force
    # A complete old-style copy cannot mask a damaged current build record.
    $null = New-Item -ItemType Directory -Path "$temp/$build/mac"
    Copy-Item "$dir/portable.*" -Destination "$temp/$build"
    Copy-Item "$dir/asar.json" -Destination "$temp/$build/mac"
    $record = Get-Content "$dir/asar.json" -Raw | ConvertFrom-Json
    $record.commit = '0' * 40
    $record | ConvertTo-Json | Set-Content "$dir/asar.json"
    Reject 'wrong commit even with legacy evidence' 'ASAR build mismatch' $load
    $job = "$dest/resources/th2-job.exe"
    Add-Content -LiteralPath $job -Value 'tamper'
    Reject 'modified job' 'Job helper mismatch' $check
    Set-ArmMachine $job
    Reject 'ARM64 job' 'Expected AMD64 PE' $check
    Set-Content "$dest/resources/app.asar" 'tamper'
    Reject 'modified ASAR' 'ASAR mismatch' $check
    Set-ArmMachine "$dest/th2code.exe"
    Reject 'ARM64 application' 'Expected AMD64 PE' $check
} finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force }
}
