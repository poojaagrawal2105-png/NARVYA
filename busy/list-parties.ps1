$ErrorActionPreference = 'Stop'
function Out-Json($obj) { $obj | ConvertTo-Json -Compress -Depth 6 }
. (Join-Path $PSScriptRoot 'load-config.ps1')
try {
  $cfg = Get-BusyConfig
  Set-Location $cfg.busyPath
  $busyPath = $cfg.busyPath; $dataPath = $cfg.dataPath; $comp = $cfg.comp; $user = $cfg.user; $pass = $cfg.pass; $fy = [int16]$cfg.fy
  $dm = New-Object -ComObject Busy2L21.CDataManager
  [void]$dm.OpenCompDataBase([ref]$busyPath, [ref]$dataPath, [ref]$comp, [ref]$user, [ref]$pass, [ref]$fy)
  $err = ''; $company = New-Object -ComObject Busy2L21.CCompany; $fy2 = [int16]$cfg.fy
  [void]$company.Load([ref]$err, [ref]$fy2)
  $ado = New-Object -ComObject Busy2LZ21.CADOServices
  $ado.OpenJetADOConnection($cfg.dbFile)
  $xml = [string]$ado.GetXMLFromQryStr('SELECT Code, Name, ParentGrp FROM Master1 WHERE MasterType=2 AND ParentGrp IN (116,117) ORDER BY Name', '', '')
  $parties = @()
  if ($xml) {
    $doc = New-Object System.Xml.XmlDocument
    $doc.LoadXml($xml)
    $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
    $ns.AddNamespace('z', '#RowsetSchema')
    foreach ($row in $doc.SelectNodes('//z:row', $ns)) {
      $name = [string]$row.GetAttribute('Name')
      if ($name) { $parties += @{ code = [string]$row.GetAttribute('Code'); name = $name; group = [string]$row.GetAttribute('ParentGrp') } }
    }
  }
  Out-Json @{ ok = $true; company = [string]$company.CompName; parties = @($parties) }
} catch {
  Out-Json @{ ok = $false; error = $_.Exception.Message }
}
