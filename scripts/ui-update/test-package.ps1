# Windows-only, offline end-to-end checks. No JANUS process, user profile, or network is used.
# Run: pwsh -NoProfile -File scripts/ui-update/test-package.ps1
[CmdletBinding()]
param([string]$Python = 'python', [string]$Git = 'git')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'Run on Windows: these checks exercise a real PE, Windows locks, and NTFS junctions.'
}
$build = (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'build.py')).FullName
$Python = (Get-Command $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$Git = (Get-Command $Git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$lab = Join-Path ([IO.Path]::GetTempPath()) ('janus-update-qa-' + [Guid]::NewGuid().ToString('N'))
$utf = New-Object Text.UTF8Encoding($false)
$checks = [Collections.Generic.List[string]]::new()
function Write-Text([string]$Path, [string]$Value) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path)) | Out-Null
    [IO.File]::WriteAllText($Path, $Value, $utf)
}
function Expect([bool]$Value, [string]$Reason) { if (-not $Value) { throw $Reason } }
function Mark([string]$Label) { $checks.Add($Label); Write-Host ('PASS ' + $Label) }
function Quote-Arg([string]$Value) {
    # No shell; use CRT quoting for the .NET Framework ProcessStartInfo fallback.
    if ($Value -notmatch '[\s"]' -and $Value.Length) { return $Value }
    return '"' + [regex]::Replace(([regex]::Replace($Value, '(\\*)"', '$1$1\"')), '(\\+)$', '$1$1') + '"'
}
function Run([string]$Tool, [string[]]$Argv, [bool]$ShouldPass = $true) {
    $si = New-Object Diagnostics.ProcessStartInfo
    $si.FileName = $Tool
    $si.Arguments = (($Argv | ForEach-Object { Quote-Arg $_ }) -join ' ')
    $si.UseShellExecute = $false
    $si.CreateNoWindow = $true
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true
    $si.WorkingDirectory = $lab
    $proc = New-Object Diagnostics.Process
    $proc.StartInfo = $si
    try {
        if (-not $proc.Start()) { throw "Could not start $Tool" }
        $out = $proc.StandardOutput.ReadToEndAsync()
        $err = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(120000)) { $proc.Kill(); throw "Timed out: $Tool" }
        $msg = ($out.GetAwaiter().GetResult() + $err.GetAwaiter().GetResult()).Trim()
        if (($proc.ExitCode -eq 0) -ne $ShouldPass) {
            throw "$([IO.Path]::GetFileName($Tool)) unexpected exit $($proc.ExitCode): $msg"
        }
        Write-Verbose "$([IO.Path]::GetFileName($Tool)) [$($proc.ExitCode)] $msg"
        return $msg
    } finally { $proc.Dispose() }
}
$main = 'desktop/renderer/src/main.js'
$brief = 'desktop/renderer/src/home-brief.js'
$base = "export const retained = 'fixture baseline';`nexport const version = 1;`n"
$next = "export const retained = 'fixture baseline';`nexport const version = 2;`n"
$newFile = "export const brief = 'manual draft';`n"
$pkg = '{"name":"solo","version":"2.6.67"}'
function Install-Fixture([string]$Name) {
    $directory = Join-Path (Join-Path $lab $Name) 'JANUS'
    Write-Text (Join-Path $directory 'JANUS.exe') ''
    $app = Join-Path $directory 'resources/app'
    Write-Text (Join-Path $app 'package.json') $pkg
    Write-Text (Join-Path $app $main) $base
    return $directory
}
function Check-State([string]$App, [bool]$IsNew) {
    $mf = Join-Path $App $main
    $nf = Join-Path $App $brief
    $expected = if ($IsNew) { $next } else { $base }
    Expect ([IO.File]::ReadAllText($mf) -ceq $expected) 'Unexpected bytes in main.js'
    Expect ([IO.File]::Exists($nf) -eq $IsNew) 'Unexpected presence of home-brief.js'
    if ($IsNew) { Expect ([IO.File]::ReadAllText($nf) -ceq $newFile) 'Added file differs' }
    Expect ([IO.File]::ReadAllText((Join-Path $App 'package.json')) -ceq $pkg) 'package.json changed'
}

[IO.Directory]::CreateDirectory($lab) | Out-Null
Write-Host "Isolated fixture: $lab"
$repo = Join-Path $lab 'repo'
$install = Install-Fixture 'portable with spaces'
$app = Join-Path $install 'resources/app'
Write-Text (Join-Path $repo $main) $base
Write-Text (Join-Path $repo 'package.json') $pkg
$null = Run $Git @('-C',$repo,'init','--quiet')
$null = Run $Git @('-C',$repo,'config','core.autocrlf','false')
$null = Run $Git @('-C',$repo,'add','--','.')
$null = Run $Git @('-C',$repo,'-c','user.name=Fixture','-c','user.email=fixture@invalid.example','-c','commit.gpgsign=false','commit','--quiet','-m','synthetic base')
$ref = Run $Git @('-C',$repo,'rev-parse','HEAD')
Write-Text (Join-Path $repo $main) $next
Write-Text (Join-Path $repo $brief) $newFile
$allow = Join-Path $lab 'allow.json'
Write-Text $allow (ConvertTo-Json -InputObject @($main,$brief) -Compress)
$exe = Join-Path $lab 'JANUS fixture update.exe'
$null = Run $Python @($build,'--repo',$repo,'--base-root',$app,'--base-ref',$ref,'--allowlist',$allow,'--out',$exe)
Expect ([IO.File]::Exists($exe)) 'Compiled package missing'
Mark 'built package offline from fixture'

$invalidInstall = Install-Fixture 'wrong base'
$invalidApp = Join-Path $invalidInstall 'resources/app'
Write-Text (Join-Path $invalidApp $main) 'different baseline'
$fake = Join-Path $lab 'invalid.exe'
$null = Run $Python @($build,'--repo',$repo,'--base-root',$invalidApp,'--base-ref',$ref,'--allowlist',$allow,'--out',$fake) $false
Expect (-not [IO.File]::Exists($fake)) 'Wrong Git preimage still produced a package'
Mark 'builder rejects a false installed baseline'
$null = Run $exe @('--dir',$invalidInstall,'--apply') $false
Expect ([IO.File]::ReadAllText((Join-Path $invalidApp $main)) -ceq 'different baseline') 'Mismatched baseline overwritten'
Expect (-not [IO.File]::Exists((Join-Path $invalidApp $brief))) 'Other file written on preflight failure'
Mark 'target with wrong preimage is untouched'

$null = Run $exe @('--dir',$install,'--verify')
Check-State $app $false
$null = Run $exe @('--dir',$install,'--apply')
Check-State $app $true
$null = Run $exe @('--dir',$install,'--apply')
Check-State $app $true
Mark 'verified and applied; repeated apply is idempotent'

# Compile and run a harmless wait-only stub. Never stop or interact with a real JANUS process.
$busy = Install-Fixture 'running copy'
$busyApp = Join-Path $busy 'resources/app'
$stub = Join-Path $busy 'JANUS.exe'
$waiter = Join-Path $lab 'FixtureWait.cs'
Write-Text $waiter 'class FixtureWait { static void Main() { System.Threading.Thread.Sleep(30000); } }'
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$null = Run $csc @('/nologo','/target:winexe',("/out:" + $stub),$waiter)
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $stub
$start.WorkingDirectory = $busy
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$waitProcess = [Diagnostics.Process]::Start($start)
try {
    Expect ((-not $waitProcess.HasExited) -and ($waitProcess.MainModule.FileName -ieq $stub)) 'Wrong process fixture'
    $null = Run $exe @('--dir',$busy,'--apply') $false
    Expect (-not $waitProcess.HasExited) 'Updater terminated the running target'
    Check-State $busyApp $false
} finally {
    if (-not $waitProcess.HasExited) { $waitProcess.Kill(); $waitProcess.WaitForExit() }
    $waitProcess.Dispose()
}
Mark 'selected installation with active process refuses mutation without closing the process'

Write-Text (Join-Path $app $main) 'edit after update'
$null = Run $exe @('--dir',$install,'--rollback') $false
Expect ([IO.File]::ReadAllText((Join-Path $app $main)) -ceq 'edit after update') 'Rollback erased a user edit'
Expect ([IO.File]::ReadAllText((Join-Path $app $brief)) -ceq $newFile) 'Rollback partly applied despite conflict'
Mark 'rollback refuses to overwrite unrecognized changes'
Write-Text (Join-Path $app $main) $base  # one file was already restored
$null = Run $exe @('--dir',$install,'--rollback')
Check-State $app $false
Mark 'mixed old/new files roll back without duplicating or losing files'

# Lock replacement of the existing file; regardless of patch order it must leave the old image.
$stream = [IO.File]::Open((Join-Path $app $main), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try { $null = Run $exe @('--dir',$install,'--apply') $false } finally { $stream.Dispose() }
Check-State $app $false
Mark 'locked-file failure leaves all installation files at baseline'
$null = Run $exe @('--dir',$install,'--apply')
$null = Run $exe @('--dir',$install,'--rollback')
Check-State $app $false
Mark 'normal rollback restores exact preimage, retry works after failure'

$linked = Install-Fixture 'junction target'
$linkedApp = Join-Path $linked 'resources/app'
$real = Join-Path $linkedApp 'desktop/renderer'
$outside = Join-Path $lab 'external fixture renderer'
# Both of these literal paths are inside this test's private lab.
$expectedPrefix = [IO.Path]::GetFullPath($lab) + [IO.Path]::DirectorySeparatorChar
foreach ($item in @($real,$outside)) {
    Expect ([IO.Path]::GetFullPath($item).StartsWith($expectedPrefix,[StringComparison]::OrdinalIgnoreCase)) 'Fixture safety check'
}
[IO.Directory]::Move($real,$outside)
$isJunction = $false
try { $null = New-Item -ItemType Junction -Path $real -Target $outside -ErrorAction Stop; $isJunction = $true }
catch { Write-Warning "SKIP NTFS junction creation: $($_.Exception.Message)" }
if ($isJunction) {
    $null = Run $exe @('--dir',$linked,'--apply') $false
    Expect ([IO.File]::ReadAllText((Join-Path $outside 'src/main.js')) -ceq $base) 'Linked external file changed'
    Expect (-not [IO.File]::Exists((Join-Path $outside 'src/home-brief.js'))) 'External file created'
    Mark 'install-time ancestor junction rejected without writing outside the installation'
}
Write-Host "Passed: $($checks.Count). Only synthetic fixture files were used. Artifacts retained at $lab."
