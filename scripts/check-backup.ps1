# Opens one nightly database export and shows what is inside it, then deletes the
# opened copy (it holds your data and the accounts' password hashes).
#
#   powershell -ExecutionPolicy Bypass -File scripts\check-backup.ps1 <downloaded .zip or .gpg>
#
# It asks for the EXPORT_PASSPHRASE: typed hidden, never saved, never printed.
# Add -Keep to leave the three .sql files in a folder for a restore (README →
# "Restoring the database"); delete that folder when you are done.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [switch]$Keep
)
$ErrorActionPreference = 'Stop'

function Find-Gpg {
  # Git for Windows' gpg is a POSIX build: it takes "C:\x" as a relative path, so it
  # gets "/c/x" paths. Any other gpg (e.g. Gpg4win) takes Windows paths.
  $git = Join-Path $env:ProgramFiles 'Git\usr\bin\gpg.exe'
  if (Test-Path $git) { return @{ Exe = $git; Msys = $true } }
  $cmd = Get-Command gpg -ErrorAction SilentlyContinue
  if ($cmd) { return @{ Exe = $cmd.Source; Msys = ($cmd.Source -like '*\usr\bin\gpg.exe') } }
  throw 'gpg was not found. It comes with Git for Windows (https://git-scm.com/download/win).'
}

function Convert-GpgPath([string]$p, [bool]$msys) {
  $full = [IO.Path]::GetFullPath($p)
  if ($msys) { return '/' + $full.Substring(0, 1).ToLower() + ($full.Substring(2) -replace '\\', '/') }
  return $full
}

function Read-CopyBlock([string[]]$lines, [string]$table) {
  # pg_dump writes each table as "COPY <table> (<columns>) FROM stdin;", one row per
  # line with tab-separated values, ending with "\.".
  $start = -1
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i].StartsWith("COPY $table (")) { $start = $i; break } }
  if ($start -lt 0) { return $null }
  $cols = ($lines[$start] -replace '^COPY [^(]+\(', '' -replace '\) FROM stdin;$', '').Split(',') | ForEach-Object { $_.Trim().Trim('"') }
  $rows = New-Object System.Collections.Generic.List[string[]]
  for ($i = $start + 1; $i -lt $lines.Count -and $lines[$i] -ne '\.'; $i++) { $rows.Add($lines[$i].Split("`t")) }
  return @{ Columns = $cols; Rows = $rows }
}

$source = (Resolve-Path $Path).Path
$temp = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Temp' # full path, not the short C:\Users\ABC~1 form
$work = Join-Path $temp ('infin8-backup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$opened = $false
try {
  # 1. The file GitHub gives you is a .zip with the encrypted .gpg inside.
  $gpgFile = $source
  if ($source -like '*.zip') {
    Expand-Archive -Path $source -DestinationPath (Join-Path $work 'zip')
    $found = Get-ChildItem (Join-Path $work 'zip') -Filter '*.gpg' -Recurse | Select-Object -First 1
    if (-not $found) { throw 'No .gpg file inside that zip. Download the "db-export-..." artifact from a run of "Nightly database export".' }
    $gpgFile = $found.FullName
  }
  $day = if ((Split-Path $gpgFile -Leaf) -match '(\d{4}-\d{2}-\d{2})') { $Matches[1] } else { 'unknown date' }

  # 2. Decrypt with the passphrase, passed to gpg on its input (not on the command line).
  $secure = Read-Host -AsSecureString 'Backup passphrase (EXPORT_PASSPHRASE)'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $bytes = [Text.UTF8Encoding]::new($false).GetBytes([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) + "`n") }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

  $home_ = Join-Path $work 'gnupg'
  New-Item -ItemType Directory -Path $home_ | Out-Null
  $tarGz = Join-Path $work 'backup.tar.gz'
  $gpg = Find-Gpg
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $gpg.Exe
  # A throwaway keyring folder and --no-autostart: nothing is added to your own gpg setup,
  # and no background gpg-agent is left running.
  $psi.Arguments = '--batch --yes --quiet --no-permission-warning --no-autostart --homedir "{0}" --pinentry-mode loopback --passphrase-fd 0 --output "{1}" --decrypt "{2}"' -f (Convert-GpgPath $home_ $gpg.Msys), (Convert-GpgPath $tarGz $gpg.Msys), (Convert-GpgPath $gpgFile $gpg.Msys)
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardError = $true
  $proc = [Diagnostics.Process]::Start($psi)
  $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  $proc.StandardInput.Close()
  [Array]::Clear($bytes, 0, $bytes.Length)
  $err = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0 -or -not (Test-Path $tarGz)) {
    if ($err -match 'Bad session key|decryption failed') { throw 'Wrong passphrase: that is not the EXPORT_PASSPHRASE this backup was locked with.' }
    throw "gpg could not open the file: $($err.Trim())"
  }
  $opened = $true

  # 3. Unpack the three SQL files.
  $out = Join-Path $work 'sql'
  New-Item -ItemType Directory -Path $out | Out-Null
  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $tarGz -C $out
  if ($LASTEXITCODE -ne 0) { throw 'The opened file is not a valid archive.' }
  Remove-Item $tarGz

  # 4. Count what is inside.
  $names = @{ space = 'spaces'; folder = 'folders'; doc = 'documents'; content = 'document texts'; platform = 'custom platforms'; nonneg = 'non-negotiables'; task = 'tasks'; goal = 'goals'; journal = 'journal days'; note = 'notes' }
  $records = Read-CopyBlock (Get-Content (Join-Path $out 'records.sql') -Encoding UTF8) 'public.records'
  $users = Read-CopyBlock (Get-Content (Join-Path $out 'auth.sql') -Encoding UTF8) 'auth.users'
  $schemaKb = [math]::Round((Get-Item (Join-Path $out 'schema.sql')).Length / 1KB, 1)

  Write-Host ''
  Write-Host "Backup from $day opened with your passphrase." -ForegroundColor Green
  Write-Host ("  Accounts:        {0}" -f $(if ($users) { $users.Rows.Count } else { 0 }))
  if ($records) {
    $k = [array]::IndexOf($records.Columns, 'kind')
    $d = [array]::IndexOf($records.Columns, 'deleted')
    $u = [array]::IndexOf($records.Columns, 'server_updated_at') # readable time; updated_at is epoch ms
    # Plain loops: a pipeline would flatten a single row into its values.
    $live = 0; $gone = 0; $byKind = @{}; $newest = ''
    foreach ($row in $records.Rows) {
      if ($row[$u] -gt $newest) { $newest = $row[$u] }
      if ($row[$d] -eq 't') { $gone++; continue }
      $live++
      $byKind[$row[$k]] = 1 + [int]$byKind[$row[$k]]
    }
    Write-Host ("  Records:         {0} (plus {1} deleted)" -f $live, $gone)
    foreach ($entry in ($byKind.GetEnumerator() | Sort-Object Value -Descending)) {
      $label = if ($names.ContainsKey($entry.Key)) { $names[$entry.Key] } else { $entry.Key }
      Write-Host ("    {0,-17}{1}" -f $label, $entry.Value)
    }
    if ($newest) { Write-Host "  Newest change:   $newest" }
  } else {
    Write-Host '  Records:         none found (records.sql has no rows)' -ForegroundColor Yellow
  }
  Write-Host "  Table structure: schema.sql, $schemaKb KB"
  Write-Host ''
  if ($Keep) {
    Write-Host "The three .sql files are in: $out" -ForegroundColor Yellow
    Write-Host 'They hold your data and password hashes. Delete that folder when the restore is done.' -ForegroundColor Yellow
  }
} finally {
  if (-not ($Keep -and $opened)) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
  if (-not $Keep -and $opened) { Write-Host 'Deleted the opened copy. The downloaded file stays locked.' }
}
