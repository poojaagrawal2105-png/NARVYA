param(
  [Parameter(Mandatory = $true)][string]$Party,
  [Parameter(Mandatory = $true)][string]$Amount,
  [string]$Narration = ''
)
$ErrorActionPreference = 'Stop'
function Out-Json($obj) { $obj | ConvertTo-Json -Compress }
. (Join-Path $PSScriptRoot 'load-config.ps1')

try {
  $amt = [decimal]$Amount
  if ($amt -le 0) { Out-Json @{ ok = $false; error = 'Amount must be greater than 0' }; exit 0 }
  $partyName = $Party.Trim()
  if (-not $partyName) { Out-Json @{ ok = $false; error = 'BUSY party name is required' }; exit 0 }

  $cfg = Get-BusyConfig
  Set-Location $cfg.busyPath
  $busyPath = $cfg.busyPath; $dataPath = $cfg.dataPath; $comp = $cfg.comp; $user = $cfg.user; $pass = $cfg.pass; $fy = [int16]$cfg.fy
  $dm = New-Object -ComObject Busy2L21.CDataManager
  [void]$dm.OpenCompDataBase([ref]$busyPath, [ref]$dataPath, [ref]$comp, [ref]$user, [ref]$pass, [ref]$fy)
  $err = ''; $company = New-Object -ComObject Busy2L21.CCompany; $fy2 = [int16]$cfg.fy
  [void]$company.Load([ref]$err, [ref]$fy2)
  try { $dm.SetCC($company) } catch {}
  try { $company.LoadMastConfig() } catch {}
  # Account masters stay unloaded until these BUSY extension objects are created.
  try { [void]$dm.CreateBusyExtObj() } catch {}
  try { [void]$dm.CreateBusyExt3Obj() } catch {}

  $ms = New-Object -ComObject Busy2L21.CMasterServices
  $exists = $false
  try { $exists = [bool]$ms.MasterNameExist($partyName, [int16]2) } catch {
    try { $exists = [bool]$ms.MasterNameExist($partyName) } catch { $exists = $false }
  }
  if (-not $exists) {
    Out-Json @{ ok = $false; error = "BUSY party not found: $partyName. Create this ledger in BUSY first, with the WhatsApp number on the party." }
    exit 0
  }

  $ts = New-Object -ComObject Busy2L21.CTranServices
  $date = (Get-Date).ToString('dd-MM-yyyy')
  $amtText = $amt.ToString('0.00')
  $safeParty = [System.Security.SecurityElement]::Escape($partyName)
  $safeNarr = [System.Security.SecurityElement]::Escape($Narration)
  $xml = "<Receipt><VchSeriesName>Main</VchSeriesName><Date>$date</Date><VchType>14</VchType><MasterName1>Cash</MasterName1><TranCurName>Rs.</TranCurName><VchOtherInfoDetails><Narration1>$safeNarr</Narration1></VchOtherInfoDetails><AccEntries><AccDetail><AccountName>Cash</AccountName><AmountType>1</AmountType><AmtMainCur>$amtText</AmtMainCur></AccDetail><AccDetail><AccountName>$safeParty</AccountName><AmountType>2</AmountType><AmtMainCur>$amtText</AmtMainCur></AccDetail></AccEntries></Receipt>"

  $v = New-Object -ComObject Busy2L21.CVchDataAcc
  $v.VchType = [int16]14
  $vt = [int16]14
  [void]$v.SetStateXML([ref]$xml, [ref]$vt)
  $canErr = ''; $raise = $false
  $can = [bool]$v.CanBeSaved([ref]$canErr, [ref]$raise)
  if (-not $can) {
    $fail = if ($canErr) { [string]$canErr } else { 'BUSY did not accept the receipt' }
    Out-Json @{ ok = $false; error = $fail }
    exit 0
  }

  $saveErr = ''; $saveRaise = $false
  $saved = [bool]$v.Save([ref]$saveErr, [ref]$saveRaise)
  if (-not $saved) {
    $fail = if ($saveErr) { [string]$saveErr } else { 'BUSY did not save the receipt' }
    Out-Json @{ ok = $false; error = $fail }
    exit 0
  }

  $vchCode = 0
  try { $vchCode = [int][Math]::Truncate([double]$v.VchCode) } catch { $vchCode = 0 }
  if ($vchCode -le 0) {
    $after = [int]$ts.GetVchLastCode()
    for ($code = $after; $code -ge 1; $code--) {
      if ($ts.VchCodeExist($code) -and [int]$ts.GetVchTypeFromVchCode($code) -eq 14) { $vchCode = $code; break }
    }
  }
  if ($vchCode -le 0 -or -not $ts.VchCodeExist($vchCode) -or [int]$ts.GetVchTypeFromVchCode($vchCode) -ne 14) {
    Out-Json @{ ok = $false; error = 'BUSY saved no receipt voucher' }
    exit 0
  }

  $savedXml = [string]$ts.GetVchXML($vchCode, $false)
  $partyOk = $savedXml -like "*<AccountName>$safeParty</AccountName>*" -or $savedXml -like "*<AccountName>$partyName</AccountName>*"
  $amtOk = $savedXml -match '<tmpTotalAmt>([^<]+)</tmpTotalAmt>' -and [decimal]$Matches[1] -eq $amt
  if (-not $partyOk -or -not $amtOk) {
    try {
      $dv = New-Object -ComObject Busy2L21.CVchDataAcc
      $codeRef = [int]$vchCode; $partial = $false
      [void]$dv.Load2([ref]$codeRef, [ref]$partial)
      $mode = 9; $delErr = ''; $delRaise = $false
      [void]$dv.Delete([ref]$mode, [ref]$delErr, [ref]$delRaise)
    } catch {}
    Out-Json @{ ok = $false; error = 'BUSY receipt did not keep the party and amount' }
    exit 0
  }

  $vchNo = ''
  try { $vchNo = [string]$ts.GetVchNoFromVchCode($vchCode) } catch { $vchNo = '' }
  $vchLabel = if ($vchNo) { $vchNo } else { ([int]$vchCode).ToString() }
  Out-Json @{ ok = $true; vch = $vchLabel; vchCode = [int]$vchCode }
} catch {
  Out-Json @{ ok = $false; error = $_.Exception.Message }
}
