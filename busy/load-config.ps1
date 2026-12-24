function Get-BusyConfig {
  $cfg = [ordered]@{
    busyPath = 'C:\BusyWin'
    dataPath = 'C:\'
    comp = 'COMP0001'
    user = 'BUSY'
    pass = 'BUSY'
    fy = 2026
    company = 'RADHA'
  }
  $file = Join-Path $PSScriptRoot 'config.json'
  if (Test-Path -LiteralPath $file) {
    $json = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    foreach ($key in @($cfg.Keys)) {
      if ($null -ne $json.$key -and [string]$json.$key -ne '') { $cfg[$key] = $json.$key }
    }
  }
  $cfg.fy = [int]$cfg.fy
  $cfg.busyPath = [string]$cfg.busyPath
  $cfg.dataPath = [string]$cfg.dataPath
  if ($cfg.dataPath -and -not $cfg.dataPath.EndsWith('\') -and -not $cfg.dataPath.EndsWith('/')) { $cfg.dataPath += '\' }
  $cfg.comp = [string]$cfg.comp
  $cfg.user = [string]$cfg.user
  $cfg.pass = [string]$cfg.pass
  $cfg.company = [string]$cfg.company
  $cfg.dbFile = Join-Path (Join-Path $cfg.dataPath $cfg.comp) ('db1' + $cfg.fy + '.bds')
  return $cfg
}
