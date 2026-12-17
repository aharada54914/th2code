param([string]$Build = '00a869b')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
foreach ($scriptFile in Get-ChildItem "$root/scripts/windows-*.ps1") {
    $null = [scriptblock]::Create((Get-Content -LiteralPath $scriptFile.FullName -Raw))
}
. "$root/scripts/windows-evidence.ps1"
function Reject($Name, $Action, $Reason) {
    try { & $Action } catch {
        if ($_.Exception.Message -notlike "$Reason*") { throw }
        Write-Output "PASS rejected $Name"
        return
    }
    throw "Accepted $Name"
}
$tap = '# tests 6','# pass 6','# fail 0','# cancelled 0','# skipped 0','# todo 0'
Assert-JobTap $tap
Reject 'skipped jobs' { Assert-JobTap ($tap -replace 'skipped 0','skipped 4') } 'Expected TAP'
Reject 'duplicate counts' { Assert-JobTap ($tap + '# pass 6') } 'Expected TAP'
$ev = "$root/artifacts/verification/$Build"
function New-DesktopFixture([bool]$History) {
    $checks = foreach ($i in 1,2) {
        [pscustomobject]@{control='blocked loopback request visible'; events=2; externalURLs=0; t3=$false; controlSeen=$true}
    }
    return [pscustomobject]@{mode='packaged'; restart=$true; history=$History; rollbackFromOfflineSnapshot=$true; netChecks=$checks}
}
$record = New-DesktopFixture $true
Assert-DesktopEvidence $record $true
$record.rollbackFromOfflineSnapshot = 'false'
Reject 'string rollback flag' { Assert-DesktopEvidence $record $true } 'Missing desktop'
$record.rollbackFromOfflineSnapshot = $false
Reject 'no rollback' { Assert-DesktopEvidence $record $true } 'Missing desktop'
$record = New-DesktopFixture $false
Assert-DesktopEvidence $record $false
$record.netChecks[1].externalURLs = 1
Assert-DesktopEvidence $record $false
$record.netChecks[1].t3 = $true
Reject 'T3 URL' { Assert-DesktopEvidence $record $false } 'Renderer observation'
$dir = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
$manifest = Get-Content "$ev/nsis.json" -Raw | ConvertFrom-Json
$zip = "$root/release/$Build/th2code-win-x64.zip"
$installer = @(Get-ChildItem "$root/release/$Build/nsis-x64/*.exe")
if ($installer.Count -ne 1) { throw 'Expected one installer' }
try {
    Expand-Archive -LiteralPath $zip -DestinationPath "$dir/reference"
    Copy-Item "$dir/reference" "$dir/copy" -Recurse
    $params = @($manifest,$installer[0].FullName,"$dir/copy/th2code.exe","$dir/reference",
        (Get-FileHash $zip).Hash,(Get-FileHash "$dir/reference/resources/app.asar").Hash,
        (Get-FileHash "$dir/reference/resources/th2-job.exe").Hash)
    $digest = Confirm-InstalledPayload @params
    Write-Output "PASS x64 copy and installer $digest"
    $params[1] = $zip
    Reject 'wrong installer' { Confirm-InstalledPayload @params } 'Installer manifest'
    $params[1] = $installer[0].FullName
    Set-Content "$dir/copy/extra.dll" 'extra'
    Reject 'extra file' { Confirm-InstalledPayload @params } 'Installed payload'
    Remove-Item "$dir/copy/extra.dll"
    if ($env:OS -ne 'Windows_NT') {
        $null = New-Item -ItemType SymbolicLink -Path "$dir/copy/link" -Target "$dir/reference"
        Reject 'link' { Confirm-InstalledPayload @params } 'Linked file'
        Remove-Item "$dir/copy/link"
    }
    Set-Content "$dir/copy/resources/app.asar" 'changed'
    Reject 'tampered ASAR' { Confirm-InstalledPayload @params } 'Installed payload'
    Remove-Item "$dir/copy/resources/app.asar"
    Reject 'missing ASAR' { Confirm-InstalledPayload @params } 'Installed payload'
} finally {
    if (Test-Path $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
}
