param(
  [Parameter(Mandatory = $true)][string]$Vch,
  [string]$Party = '',
  [string]$Amount = '',
  [string]$Narration = ''
)
$ErrorActionPreference = 'Stop'
function Out-Json($obj) { $obj | ConvertTo-Json -Compress }
. (Join-Path $PSScriptRoot 'load-config.ps1')

$vchCode = 0
$vchNum = 0.0
if (-not ([int]::TryParse($Vch, [ref]$vchCode) -and $vchCode -gt 0)) {
  if ([double]::TryParse($Vch, [ref]$vchNum) -and $vchNum -gt 0) { $vchCode = [int][Math]::Truncate($vchNum) }
}
if ($vchCode -le 0) {
  Out-Json @{ ok = $false; sms = 'failed'; error = 'BUSY voucher code is required to send the receipt' }
  return
}

try {
  $cfg = Get-BusyConfig
  Set-Location $cfg.busyPath
  $busyPath = $cfg.busyPath; $dataPath = $cfg.dataPath; $comp = $cfg.comp; $user = $cfg.user; $pass = $cfg.pass; $fy = [int16]$cfg.fy
  $dm = New-Object -ComObject Busy2L21.CDataManager
  [void]$dm.OpenCompDataBase([ref]$busyPath, [ref]$dataPath, [ref]$comp, [ref]$user, [ref]$pass, [ref]$fy)
  $err = ''; $company = New-Object -ComObject Busy2L21.CCompany; $fy2 = [int16]$cfg.fy
  [void]$company.Load([ref]$err, [ref]$fy2)
  try { $dm.SetCC($company) } catch {}
  try { $company.LoadMastConfig() } catch {}
  try { [void]$dm.CreateBusyExtObj() } catch {}
  try { [void]$dm.CreateBusyExt3Obj() } catch {}

  $ts = New-Object -ComObject Busy2L21.CTranServices
  if (-not $ts.VchCodeExist($vchCode) -or [int]$ts.GetVchTypeFromVchCode($vchCode) -ne 14) {
    Out-Json @{ ok = $false; sms = 'failed'; error = "BUSY receipt voucher $vchCode was not found" }
    return
  }
  $xml = [string]$ts.GetVchXML($vchCode, $false)
  $partyName = $Party.Trim()
  if ($xml -match '<AccountName>([^<]+)</AccountName>\s*<AmountType>2</AmountType>') { $partyName = $Matches[1] }
  $amtText = $Amount
  if ($xml -match '<tmpTotalAmt>([^<]+)</tmpTotalAmt>') { $amtText = ([decimal]$Matches[1]).ToString('0.00') }
  $narr = $Narration
  if ($xml -match '<Narration1>([^<]*)</Narration1>') { $narr = $Matches[1] }
  $vchDate = ''
  if ($xml -match '<Date>([^<]+)</Date>') { $vchDate = $Matches[1] }
  $partyCode = 0
  if ($xml -match '<AmountType>2</AmountType>[\s\S]*?<tmpAccCode>(\d+)</tmpAccCode>') { $partyCode = [int]$Matches[1] }
  $ms = New-Object -ComObject Busy2L21.CMasterServices
  $phone = ''
  if ($partyCode -gt 0) {
    try {
      $all = $true; $wa = $true
      $phone = [string]$ms.GetMobileofMasterFromCode($partyCode, [ref]$all, [ref]$wa)
    } catch { $phone = '' }
  }
  $phone = ($phone -replace '\D', '')
  if ($phone.Length -eq 10) { $phone = '91' + $phone }
  if ($phone.Length -lt 11) {
    Out-Json @{ ok = $false; sms = 'failed'; error = "No WhatsApp number on BUSY party $partyName" }
    return
  }
  Out-Json @{
    ok = $true
    sms = 'ready'
    phone = $phone
    party = $partyName
    amount = $amtText
    date = $vchDate
    narration = $narr
    company = [string]$company.CompName
    vch = [string]$vchCode
  }
} catch {
  Out-Json @{ ok = $false; sms = 'failed'; error = $_.Exception.Message }
}
