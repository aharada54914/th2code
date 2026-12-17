$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows required' }
$cpu = @(Get-CimInstance Win32_Processor | Select-Object Manufacturer,Architecture,Name)
$os = Get-CimInstance Win32_OperatingSystem
$system = Get-CimInstance Win32_ComputerSystem
$native = [ordered]@{}
$tools = [ordered]@{}
foreach ($item in 'node','git','codex','claude','gemini','agy') {
    $native[$item] = [bool]($env:PATH.Split(';') | Where-Object {
        $dir = $_.Trim('"')
        $dir -match '^[a-z]:[\\/]' -and [IO.File]::Exists([IO.Path]::Combine($dir, "$item.exe"))
    })
    $tools[$item] = [bool](Get-Command $item -CommandType Application -ErrorAction SilentlyContinue)
}
[ordered]@{
    os = $os.Caption
    build = $os.BuildNumber
    osArchitecture = $os.OSArchitecture
    processArchitecture = $env:PROCESSOR_ARCHITECTURE
    cpu = $cpu
    model = $system.Model
    productType = $os.ProductType
    systemManufacturer = $system.Manufacturer
    hypervisorPresent = $system.HypervisorPresent
    desktopSession = [bool](Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -gt 0 })
    interactiveProcess = ([Diagnostics.Process]::GetCurrentProcess().SessionId -gt 0)
    nativeExeOnLocalPath = $native
    toolsOnCurrentPath = $tools
} | ConvertTo-Json -Depth 4 -Compress
