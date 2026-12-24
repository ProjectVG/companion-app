# 빌드한 앱 + 엔진(echo)의 메모리를 잰다. 끝에 main만 강제 종료해 엔진이 stdin EOF로 끝나는지도 본다.
#   pwsh scripts/r0/memory.ps1 -DataDir <임시 폴더> [-Pack <팩 폴더> -Model <상대 경로>] [-Seconds 30]
param([Parameter(Mandatory)][string]$DataDir, [string]$Pack = '', [string]$Model = '', [int]$Seconds = 30)
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$env:COMPANION_FEATURES = 'all'
$env:COMPANION_USER_DATA = $DataDir
$env:COMPANION_PACK_DIR = $Pack
$env:COMPANION_L2D_MODEL = $Model
$env:COMPANION_OPEN_WINDOWS = if ($Model) { 'overlay' } else { '' }
$main = Start-Process "$root/node_modules/electron/dist/electron.exe" -ArgumentList "`"$root`"" -PassThru
Start-Sleep -Seconds $Seconds

$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine
$tree = @($all | Where-Object ProcessId -eq $main.Id)
for ($i = 0; $i -lt $tree.Count; $i++) { $tree += @($all | Where-Object ParentProcessId -eq $tree[$i].ProcessId) }
$perf = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess, WorkingSet, WorkingSetPrivate, PrivateBytes
$rows = foreach ($p in $tree) {
  $m = $perf | Where-Object IDProcess -eq $p.ProcessId
  $kind = if ($p.CommandLine -match '--type=([\w-]+)') { $Matches[1] } elseif ($p.Name -like 'python*') { 'engine' } else { 'main' }
  [pscustomobject]@{ kind = $kind; name = $p.Name; pid = $p.ProcessId
    wsMB = [math]::Round($m.WorkingSet / 1MB); privateWsMB = [math]::Round($m.WorkingSetPrivate / 1MB); commitMB = [math]::Round($m.PrivateBytes / 1MB) }
}
$rows | Format-Table -AutoSize | Out-String
'합계 WS {0} MB, 개인 WS {1} MB, 커밋 {2} MB' -f ($rows | Measure-Object wsMB -Sum).Sum, ($rows | Measure-Object privateWsMB -Sum).Sum, ($rows | Measure-Object commitMB -Sum).Sum

$engine = @($tree | Where-Object Name -like 'python*')
Stop-Process -Id $main.Id -Force
Start-Sleep -Seconds 5
$left = @($engine | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue })
'main 강제 종료 5초 뒤 남은 엔진 프로세스: {0}' -f $left.Count
