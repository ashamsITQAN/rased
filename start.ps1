# Starts Rased on this computer only, with nothing to install: Windows PowerShell 5.1, a part of Windows 10 and 11, serves the
# page (Ahmad, 23 Dec: the folder copied to another computer did not start; the launcher needed Python, which Windows has not).
# It looks first for what would stop it, and says it in Arabic: files left out of the copy, no Quran Lab key, a port in use,
# no Chrome or Edge. Run by "شغّل راصد.bat". -Test: no browser and no message windows, all of it printed (for checks).
param([int]$Port = 8771, [switch]$Test)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8; $Host.UI.RawUI.WindowTitle = "راصد" } catch { }

function Show-Message([string]$Text, [string]$Icon = "Error") {
  if ($Test) { Write-Host "[$Icon] $Text"; return }
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($Text, "راصد", "OK", $Icon, "Button1", "RtlReading, RightAlign")
}

# 1. the whole folder: every script the page asks for
$page = Join-Path $root "index.html"
$missing = @()
if (-not (Test-Path -LiteralPath $page)) { $missing += "index.html" }
else {
  $html = [IO.File]::ReadAllText($page, $utf8)
  foreach ($m in [regex]::Matches($html, '<script (?:defer )?src="([\w.-]+\.js)(?:\?[^"]*)?"')) {
    $n = $m.Groups[1].Value
    if ($n -ne "quranlab-key.js" -and -not (Test-Path -LiteralPath (Join-Path $root $n))) { $missing += $n }
  }
}
if ($missing.Count) {
  Show-Message ("ملفات ناقصة من مجلد راصد:`n" + ($missing -join "`n") + "`n`nانسخ المجلد كله، لا ملف التشغيل وحده. وإن كان مضغوطًا (ZIP) ففكّ الضغط أولًا (زر الفأرة الأيمن ثم «استخراج الكل»)، ثم شغّله من المجلد المفكوك.")
  exit 2
}

# 2. the Quran Lab key: asked for once, and kept in quranlab-key.js (git-ignored)
$keyFile = Join-Path $root "quranlab-key.js"
$hasKey = (Test-Path -LiteralPath $keyFile) -and ([IO.File]::ReadAllText($keyFile, $utf8) -match 'QURANLAB_KEY\s*=\s*["''][^"'']+["'']')
if (-not $hasKey) {
  if ($Test) { Write-Host "[Key] missing" }
  else {
    Add-Type -AssemblyName Microsoft.VisualBasic
    $ask = "الصق مفتاح Quran Lab هنا (مرة واحدة على هذا الحاسب).`n`nتجده في ملف quranlab-key.js في مجلد راصد على حاسبك الأول، أو تأخذ مفتاح تطوير للويب من sdk.quranlab.ai"
    while ($true) {
      $k = [Microsoft.VisualBasic.Interaction]::InputBox($ask, "راصد").Trim()
      if (-not $k) { Show-Message "سيُفتح راصد بلا مفتاح: المراجعة تعمل، والتزمين لا يعمل حتى تضع المفتاح. شغّله مرة أخرى ليسألك عنه." "Warning"; break }
      $f = [regex]::Match($k, 'qlk_[\w.-]+')
      if ($f.Success) {
        try { [IO.File]::WriteAllText($keyFile, "// The Quran Lab web key of this computer. Git-ignored: never commit.`r`nwindow.QURANLAB_KEY = `"" + $f.Value + "`";`r`n", $utf8) }
        catch { Show-Message "تعذّرت كتابة المفتاح: المجلد لا يقبل الكتابة. انقل مجلد راصد إلى سطح المكتب أو إلى القرص D ثم شغّله." }
        break
      }
      Show-Message "هذا ليس مفتاح Quran Lab: المفتاح يبدأ بـ qlk_" "Warning"
    }
  }
}

# 3. the browser: the default one when it is Chrome or Edge (its settings and its copy of the model are there), else either
function Open-Page([string]$Url) {
  if ($Test) { Write-Host "[Open] $Url"; return }
  $id = ""
  try { $id = (Get-ItemProperty "HKCU:\SOFTWARE\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice").ProgId } catch { }
  if ($id -match '^(ChromeHTML|MSEdgeHTM)') { Start-Process $Url; return }
  foreach ($exe in "chrome.exe", "msedge.exe") {
    foreach ($hive in "HKCU:", "HKLM:") {
      $p = $null
      try { $p = (Get-ItemProperty "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$exe").'(default)' } catch { }
      if ($p) { $p = $p.Trim('"'); if (Test-Path -LiteralPath $p) { Start-Process -FilePath $p -ArgumentList $Url; return } }
    }
  }
  Show-Message "راصد يحتاج متصفح Chrome أو Edge، ولم أجدهما على هذا الحاسب. ثبّت أحدهما ثم شغّل راصد مرة أخرى." "Warning"
  Start-Process $Url
}

# 4. the port: this same Rased already open there is only shown again; another program's is passed over
function Test-SameRased([int]$P) {
  try {
    $wc = New-Object System.Net.WebClient; $wc.Proxy = $null
    return ($utf8.GetString($wc.DownloadData("http://localhost:$P/index.html")) -ceq $html)
  } catch { return $false }
}
$listener = $null; $why = ""
foreach ($p in $Port..($Port + 9)) {
  $used = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $p }
  if ($used) {
    if (Test-SameRased $p) { Write-Host "راصد يعمل بالفعل في نافذة أخرى، وفُتحت صفحته."; Open-Page "http://localhost:$p/"; exit 0 }
    $why = "المنفذ $p يستعمله برنامج آخر"; continue
  }
  try { $l = New-Object System.Net.HttpListener; $l.Prefixes.Add("http://localhost:$p/"); $l.Start(); $listener = $l; $Port = $p; break }
  catch { $why = $_.Exception.Message }
}
if (-not $listener) { Show-Message "تعذّر تشغيل راصد على هذا الحاسب.`n`nالسبب: $why`n`nصوّر هذه الرسالة وأرسلها."; exit 3 }

$url = "http://localhost:$Port/"
Write-Host "راصد يعمل على $url"
Write-Host "أبقِ هذه النافذة مفتوحة، وأغلقها لإيقافه."
Write-Host "المستودع وآخر نسخة: https://github.com/ashamsITQAN/rased"
Open-Page $url

# 5. the page's files, this folder's only, checked again by the browser each time (no-cache): never an old copy of the tool
$types = @{ ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript; charset=utf-8"; ".json" = "application/json; charset=utf-8"; ".css" = "text/css; charset=utf-8"; ".md" = "text/plain; charset=utf-8"; ".svg" = "image/svg+xml"; ".png" = "image/png"; ".ico" = "image/x-icon"; ".wasm" = "application/wasm" }
$base = $root.TrimEnd("\") + "\"
while ($listener.IsListening) {
  $task = $listener.GetContextAsync()
  while (-not $task.Wait(500)) { }
  $c = $task.Result; $r = $c.Response
  try {
    $rel = [Uri]::UnescapeDataString($c.Request.Url.AbsolutePath).TrimStart("/")
    if (-not $rel) { $rel = "index.html" }
    $file = [IO.Path]::GetFullPath($base + $rel.Replace("/", "\"))
    $r.Headers.Add("Cache-Control", "no-cache")
    if (-not $file.StartsWith($base, [StringComparison]::OrdinalIgnoreCase) -or $rel -match '(^|/)\.' -or -not [IO.File]::Exists($file)) { $r.StatusCode = 404 }
    else {
      $type = $types[[IO.Path]::GetExtension($file).ToLowerInvariant()]
      $r.ContentType = $(if ($type) { $type } else { "application/octet-stream" })
      $bytes = [IO.File]::ReadAllBytes($file); $r.ContentLength64 = $bytes.Length
      if ($c.Request.HttpMethod -ne "HEAD") { $r.OutputStream.Write($bytes, 0, $bytes.Length) }
    }
  } catch { try { $r.StatusCode = 500 } catch { } }
  finally { try { $r.Close() } catch { } }
}
