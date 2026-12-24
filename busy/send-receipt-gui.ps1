param(
  [Parameter(Mandatory = $true)][string]$Vch,
  [string]$Party = '',
  [string]$Amount = '',
  [string]$Narration = '',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
function Out-Json($obj) { $obj | ConvertTo-Json -Compress }
. (Join-Path $PSScriptRoot 'load-config.ps1')
$cfg = Get-BusyConfig

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BusyGuiSend {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint procId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int dwData, int dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
}
"@

function Focus-Busy([IntPtr]$Hwnd) {
  $fore = [BusyGuiSend]::GetForegroundWindow()
  $forePid = 0; $busyPid = 0
  $foreTid = [BusyGuiSend]::GetWindowThreadProcessId($fore, [ref]$forePid)
  $busyTid = [BusyGuiSend]::GetWindowThreadProcessId($Hwnd, [ref]$busyPid)
  $curTid = [BusyGuiSend]::GetCurrentThreadId()
  [void][BusyGuiSend]::AttachThreadInput($curTid, $foreTid, $true)
  [void][BusyGuiSend]::AttachThreadInput($curTid, $busyTid, $true)
  [BusyGuiSend]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [void][BusyGuiSend]::ShowWindow($Hwnd, 3)
  [void][BusyGuiSend]::BringWindowToTop($Hwnd)
  [void][BusyGuiSend]::SetForegroundWindow($Hwnd)
  [BusyGuiSend]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 200
  return @{ Cur = $curTid; Fore = $foreTid; Busy = $busyTid }
}

function Release-Busy($Focus) {
  if (-not $Focus) { return }
  [void][BusyGuiSend]::AttachThreadInput($Focus.Cur, $Focus.Fore, $false)
  [void][BusyGuiSend]::AttachThreadInput($Focus.Cur, $Focus.Busy, $false)
}

function Send-BusyKeys([IntPtr]$Hwnd, [string]$Keys) {
  $focus = Focus-Busy $Hwnd
  [System.Windows.Forms.SendKeys]::SendWait($Keys)
  Release-Busy $focus
}

function Await-WinRt($Operation, [Type]$ResultType) {
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function Read-ScreenText([int]$X, [int]$Y, [int]$W, [int]$H) {
  $bmp = New-Object System.Drawing.Bitmap $W, $H
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
  $path = Join-Path $env:TEMP 'autolek-sms-ocr.png'
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $software = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  $result = Await-WinRt ($engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose()
  return [string]$result.Text
}

function Select-WhatsAppApi([IntPtr]$Hwnd, [int]$ProcessId) {
  $focus = Focus-Busy $Hwnd
  Click-At 620 178
  Start-Sleep -Milliseconds 400
  $item = Find-BusyName $ProcessId 'WhatsApp API'
  if ($item) {
    $r = $item.Current.BoundingRectangle
    Click-At ([int]($r.X + $r.Width / 2)) ([int]($r.Y + $r.Height / 2))
  } else {
    Click-At 620 228
  }
  Release-Busy $focus
  Start-Sleep -Milliseconds 900
}

function Click-At([int]$X, [int]$Y) {
  [void][BusyGuiSend]::SetCursorPos($X, $Y)
  [BusyGuiSend]::mouse_event(0x0002, 0, 0, 0, 0)
  [BusyGuiSend]::mouse_event(0x0004, 0, 0, 0, 0)
}

function Get-BusyWindows([int]$ProcessId) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ProcessId)
  return $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
}

function Test-BusyVisible($El) {
  if (-not $El) { return $false }
  $r = $El.Current.BoundingRectangle
  return ($r.Width -gt 0 -and $r.Height -gt 0 -and $r.X -gt -100 -and $r.Y -gt -100)
}

function Find-BusyName([int]$ProcessId, [string]$Name) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $Name)
  foreach ($w in (Get-BusyWindows $ProcessId)) {
    foreach ($el in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
      if (Test-BusyVisible $el) { return $el }
    }
  }
  return $null
}

function Find-BusyNameLike([int]$ProcessId, [string]$Pattern) {
  foreach ($w in (Get-BusyWindows $ProcessId)) {
    foreach ($el in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      $n = [string]$el.Current.Name
      if ($n -and $n -match $Pattern -and (Test-BusyVisible $el)) { return $el }
    }
  }
  return $null
}

function Click-BusyName([int]$ProcessId, [string]$Name) {
  $el = Find-BusyName $ProcessId $Name
  if (-not $el) { return $false }
  $r = $el.Current.BoundingRectangle
  Click-At ([int]($r.X + $r.Width / 2)) ([int]($r.Y + $r.Height / 2))
  return $true
}

function Get-ReceiptNarration([int]$ProcessId) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'ThunderRT6TextBox')
  foreach ($w in (Get-BusyWindows $ProcessId)) {
    foreach ($el in $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
      $n = [string]$el.Current.Name
      if ($n -match 'Cash collection #' -and (Test-BusyVisible $el)) { return $n }
    }
  }
  return ''
}

function Get-BusyWindow([int]$ProcessId) {
  $script:foundHwnd = [IntPtr]::Zero
  $cb = [BusyGuiSend+EnumProc]{
    param($h, $l)
    if (-not [BusyGuiSend]::IsWindowVisible($h)) { return $true }
    $winPid = 0
    [void][BusyGuiSend]::GetWindowThreadProcessId($h, [ref]$winPid)
    if ($winPid -ne $ProcessId) { return $true }
    $sb = New-Object System.Text.StringBuilder 512
    [void][BusyGuiSend]::GetWindowText($h, $sb, 512)
    $title = $sb.ToString()
    if ($title -match 'Busy 21' -and $title -match [regex]::Escape($cfg.company)) {
      $script:foundHwnd = $h
      return $false
    }
    return $true
  }
  [void][BusyGuiSend]::EnumWindows($cb, [IntPtr]::Zero)
  return $script:foundHwnd
}

try {
  [void][BusyGuiSend]::SetProcessDPIAware()
  $vchCode = 0
  $vchNum = 0.0
  if ([int]::TryParse($Vch, [ref]$vchCode) -and $vchCode -gt 0) {
  } elseif ([double]::TryParse($Vch, [ref]$vchNum) -and $vchNum -gt 0) {
    $vchCode = [int][Math]::Truncate($vchNum)
  }
  if ($vchCode -le 0) {
    Out-Json @{ ok = $false; sms = 'failed'; error = 'BUSY voucher code is required to send the receipt' }
    return
  }

  $busy = Get-Process -Name Busy21 -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $busy) {
    Out-Json @{ ok = $false; sms = 'failed'; error = 'BUSY is not open, so the receipt SMS screen cannot be used' }
    return
  }
  $hwnd = Get-BusyWindow ([int]$busy.Id)
  if ($hwnd -eq [IntPtr]::Zero) {
    Out-Json @{ ok = $false; sms = 'failed'; error = 'BUSY company window was not found' }
    return
  }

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
  if (-not $narr) {
    Out-Json @{ ok = $false; sms = 'failed'; error = "BUSY receipt $vchCode has no narration to match on screen" }
    return
  }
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
  $phoneTail = $phone.Substring($phone.Length - 10)

  $procId = [int]$busy.Id
  $null = Focus-Busy $hwnd

  if (Find-BusyName $procId 'Send') { [void](Click-BusyName $procId 'Quit'); Start-Sleep -Milliseconds 600 }
  if (Find-BusyNameLike $procId 'SMS\(s\) sent successfully') { [void](Click-BusyName $procId 'OK'); Start-Sleep -Milliseconds 400 }
  if (Find-BusyName $procId 'Quit' -and (Get-ReceiptNarration $procId)) {
    [void](Click-BusyName $procId 'Quit')
    Start-Sleep -Milliseconds 700
  }

  if (-not (Find-BusyName $procId 'OK') -or -not (Find-BusyNameLike $procId 'Select Voucher To Modify')) {
    $null = Focus-Busy $hwnd
    Click-At 300 42
    Start-Sleep -Milliseconds 500
    Click-At 300 192
    Start-Sleep -Milliseconds 500
    Click-At 310 232
    Start-Sleep -Milliseconds 900
  }
  if (-not (Click-BusyName $procId 'OK')) {
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = 'BUSY receipt Modify dialog did not open' }
    return
  }
  Start-Sleep -Milliseconds 1000

  $matched = $false
  $seen = @{}
  for ($i = 0; $i -lt 40; $i++) {
    $current = ''
    for ($r = 0; $r -lt 4 -and -not $current; $r++) {
      $current = Get-ReceiptNarration $procId
      if (-not $current) { Start-Sleep -Milliseconds 250 }
    }
    if ($current -and $current.Trim() -eq $narr.Trim()) { $matched = $true; break }
    if ($current) {
      if ($seen.ContainsKey($current) -and $i -gt 0) { break }
      $seen[$current] = $true
    }
    Send-BusyKeys $hwnd '{PGDN}'
    Start-Sleep -Milliseconds 700
  }
  if (-not $matched) {
    if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit') }
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = "BUSY receipt $vchCode was not found on the Modify screen" }
    return
  }

  Send-BusyKeys $hwnd '%s'
  Start-Sleep -Milliseconds 900
  # STANDARD is the first format. Do not move down to SMS.
  Send-BusyKeys $hwnd '{F2}'
  Start-Sleep -Milliseconds 1000
  if (Find-BusyName $procId 'No') {
    [void](Click-BusyName $procId 'No')
    Start-Sleep -Milliseconds 700
  }
  if (Find-BusyNameLike $procId 'Standard Format is not configured') {
    [void](Click-BusyName $procId 'OK')
    Start-Sleep -Milliseconds 800
  }

  if (-not (Find-BusyName $procId 'Send')) {
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = 'BUSY SMS send screen did not open' }
    return
  }

  Select-WhatsAppApi $hwnd $procId
  $needAmt = ([decimal]$amtText).ToString('0')
  $messageText = Read-ScreenText 180 320 640 150
  $ocrAmt = ($messageText -replace '[^\d]', '')
  if ($messageText -notmatch 'Receipt' -or $ocrAmt -notmatch $needAmt) {
    Select-WhatsAppApi $hwnd $procId
    $messageText = Read-ScreenText 180 320 640 150
    $ocrAmt = ($messageText -replace '[^\d]', '')
  }
  if ($messageText -notmatch 'Receipt' -or $ocrAmt -notmatch $needAmt) {
    if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit') }
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = 'BUSY WhatsApp API did not fill the receipt message'; detail = $messageText }
    return
  }
  if (-not (Find-BusyNameLike $procId $phoneTail)) {
    if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit') }
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = "BUSY SMS screen did not show WhatsApp number $phoneTail" }
    return
  }

  if ($DryRun) {
    if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit'); Start-Sleep -Milliseconds 500 }
    if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit') }
    Out-Json @{ ok = $true; sms = 'ready'; phone = $phone; vch = [string]$vchCode; narration = $narr; message = $messageText }
    return
  }

  if (-not (Click-BusyName $procId 'Send')) {
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = 'BUSY Send button was not found' }
    return
  }

  $sentOk = $false
  $failText = ''
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if ((Find-BusyName $procId 'SMS Sent !!') -or (Find-BusyNameLike $procId 'sent successfully')) { $sentOk = $true; break }
    if (Find-BusyNameLike $procId 'Invalid Data') { $failText = 'BUSY rejected the SMS as invalid data'; break }
    $bad = Find-BusyNameLike $procId 'fail|could not|not sent|unable'
    if ($bad) { $failText = [string]$bad.Current.Name; break }
  }
  if (Find-BusyName $procId 'OK') { [void](Click-BusyName $procId 'OK'); Start-Sleep -Milliseconds 400 }
  if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit'); Start-Sleep -Milliseconds 400 }
  if (Find-BusyName $procId 'Quit') { [void](Click-BusyName $procId 'Quit') }

  if ($sentOk) {
    Out-Json @{ ok = $true; sms = 'sent'; phone = $phone; vch = [string]$vchCode }
    return
  }
  if ($failText) {
    Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = $failText }
    return
  }
  Out-Json @{ ok = $false; sms = 'failed'; phone = $phone; error = 'BUSY did not confirm that the receipt SMS was sent' }
} catch {
  Out-Json @{ ok = $false; sms = 'failed'; error = $_.Exception.Message }
}
