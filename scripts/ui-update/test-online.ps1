# Real PE + old Windows updater handoff, entirely offline and isolated.
[CmdletBinding()]
param([string]$Python='python',[string]$Git='git')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows only.' }
$builder=(Get-Item -LiteralPath (Join-Path $PSScriptRoot 'build.py')).FullName
$Python=(Get-Command $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$Git=(Get-Command $Git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$lab=Join-Path ([IO.Path]::GetTempPath()) ('janus-two-base-qa-' + [Guid]::NewGuid().ToString('N'))
$enc=[Text.UTF8Encoding]::new($false)
$ok=[Collections.Generic.List[string]]::new()
function Put([string]$Path,[string]$Text) {
    $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    [IO.File]::WriteAllText($Path,$Text,$enc)
}
function Test-That([bool]$Value,[string]$Why) { if(-not $Value){throw $Why} }
function Done([string]$Label){$ok.Add($Label); Write-Host ('PASS ' + $Label)}
function Quote([string]$S) {
    if($S.Length -gt 0 -and $S -notmatch '[\s"]'){return $S}
    return '"'+[regex]::Replace(([regex]::Replace($S,'(\\*)"','$1$1\"')),'(\\+)$','$1$1')+'"'
}
function Proc([string]$File,[string[]]$Argv) {
    $si=[Diagnostics.ProcessStartInfo]::new()
    $si.FileName=$File; $si.WorkingDirectory=$lab
    $si.UseShellExecute=$false; $si.CreateNoWindow=$true
    $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
    $si.Arguments=(($Argv|ForEach-Object {Quote $_}) -join ' ')
    return [Diagnostics.Process]::Start($si)
}
function Run([string]$File,[string[]]$Argv,[bool]$Success=$true) {
    $p=Proc $File $Argv
    try {
        $out=$p.StandardOutput.ReadToEndAsync();$err=$p.StandardError.ReadToEndAsync()
        if(-not $p.WaitForExit(45000)){$p.Kill();throw "Timed out: $File"}
        $msg=($out.GetAwaiter().GetResult()+$err.GetAwaiter().GetResult()).Trim()
        if(($p.ExitCode -eq 0) -ne $Success){throw "$([IO.Path]::GetFileName($File)) exit $($p.ExitCode): $msg"}
        Write-Verbose "$([IO.Path]::GetFileName($File)) [$($p.ExitCode)] $msg"
        return $msg
    } finally {$p.Dispose()}
}
$null=[IO.Directory]::CreateDirectory($lab)
Write-Host "Isolated fixture: $lab"
$repo=Join-Path $lab 'fixture git'
$null=[IO.Directory]::CreateDirectory($repo)
$null=Run $Git @('-C',$repo,'init','--quiet')
$null=Run $Git @('-C',$repo,'config','core.autocrlf','false')
$main='desktop/renderer/src/main.js'
$add='desktop/renderer/src/home-brief.js'
$meta='desktop/main/main.js'
$destVersion='2.6.68'
$added="export const brief = 'fixture';"
$stub=Join-Path $lab 'JANUS.exe'
$stubSrc=Join-Path $lab 'FixtureWait.cs'
# The fixture writes a completion marker before *natural* exit, including whether its
# package.json was still at the old version. The updater must wait, never terminate it.
Put $stubSrc @'
using System;
using System.IO;
using System.Threading;
using System.Text.RegularExpressions;
class FixtureWait {
    static void Main(string[] a) {
        string baseDir=AppDomain.CurrentDomain.BaseDirectory, marker=Path.Combine(baseDir,"fixture-restart-log");
        if (a.Length!=4) {
            if (a.Length!=0) { File.AppendAllText(marker,"unexpected-args\n"); return; }
            string pkg=File.ReadAllText(Path.Combine(baseDir,"resources","app","package.json"));
            string entry=File.ReadAllText(Path.Combine(baseDir,"resources","app","desktop","main","main.js"));
            string ver=Regex.Match(pkg,"\"version\"\\s*:\\s*\"([^\"]+)\"").Groups[1].Value;
            string main=Regex.Match(entry,"const VERSION = '([^']+)';").Groups[1].Value;
            File.AppendAllText(marker,ver+"|"+main+"\n");
            return;
        }
        Thread.Sleep(Int32.Parse(a[0]));
        bool ok=File.ReadAllText(a[2]).Contains(a[3]);
        File.WriteAllText(a[1], ok ? "natural-before-update" : "changed-before-exit");
    }
}
'@
$csc=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$null=Run $csc @('/nologo','/target:winexe',("/out:"+$stub),$stubSrc)
$variants=@()
$cases=@()
foreach($v in @('2.6.66','2.6.67')){
    $dir=Join-Path (Join-Path $lab ('test v'+$v)) 'JANUS'
    $app=Join-Path $dir 'resources/app'
    $src=Join-Path $lab ('source v'+$v)
    $basePackage=if($v -eq '2.6.66') {'{"name":"solo","version":"2.6.66","marker":"v66-private-layout"}'} else {
        '{ "marker" : "other-layout", "version": "2.6.67", "name":"solo" }'
    }
    $baseMain="const VERSION = '" + $v + "';`n// preserved " + $v.Substring(4)
    $baseText="export const previous = '" + $v + "';"
    $newText="export const current = 'safe-preview-" + $v.Substring(4) + "';"
    foreach($path in @($repo,$app,$src)){
        Put (Join-Path $path 'package.json') $basePackage
        Put (Join-Path $path $meta) $baseMain
        Put (Join-Path $path $main) $baseText
    }
    [IO.File]::Copy($stub,(Join-Path $dir 'JANUS.exe'))
    Put (Join-Path $src $main) $newText
    Put (Join-Path $src $add) $added
    $null=Run $Git @('-C',$repo,'add','--','.')
    $null=Run $Git @('-C',$repo,'-c','user.name=Fixture','-c','user.email=user@invalid.example','-c','commit.gpgsign=false','commit','--quiet','-m',('fixture '+$v))
    $rev=Run $Git @('-C',$repo,'rev-parse','HEAD')
    $variants+=@{baseVersion=$v;baseRef=$rev;baseRoot=$app;sourceRoot=$src;files=@($main,$add)}
    # These sentinels never contain real profile data.
    $inside=Join-Path $dir 'portable-data/keep.json'
    $outside=Join-Path ([IO.Path]::GetDirectoryName($dir)) 'Solo-2.6.0-profile/home/keep.json'
    Put $inside 'untouched-local'; Put $outside 'untouched-sibling'
    $cases+=@{dir=$dir;app=$app;v=$v;pkg=$basePackage;baseMain=$baseMain;before=$baseText;after=$newText;inside=$inside;outside=$outside}
}
function Image-State($C,[bool]$New) {
    $pkgText=[IO.File]::ReadAllText((Join-Path $C.app 'package.json'))
    $runtime=[IO.File]::ReadAllText((Join-Path $C.app $meta))
    $ui=[IO.File]::ReadAllText((Join-Path $C.app $main))
    $extra=Join-Path $C.app $add
    if($New){
        # Old metadata remains byte-for-byte the same except for the version selector.
        Test-That ($pkgText -ceq $C.pkg.Replace($C.v,$destVersion)) 'Updated package metadata changed more than version'
        Test-That ($runtime -ceq $C.baseMain.Replace(("'" + $C.v + "'"),("'" + $destVersion + "'"))) 'Bad runtime version marker'
        Test-That ($ui -ceq $C.after -and [IO.File]::ReadAllText($extra) -ceq $added) 'Wrong variant payload'
    } else {
        Test-That ($pkgText -ceq $C.pkg -and $runtime -ceq $C.baseMain) 'Original metadata was not preserved'
        Test-That ($ui -ceq $C.before -and -not [IO.File]::Exists($extra)) 'Not at original baseline'
    }
    Test-That ([IO.File]::ReadAllText($C.inside) -ceq 'untouched-local') 'Touched portable-data'
    Test-That ([IO.File]::ReadAllText($C.outside) -ceq 'untouched-sibling') 'Touched sibling user profile'
}
# The restarted no-arg child may outlive its installer by a few milliseconds.
function Start-Count($C) {
    $marker=Join-Path $C.dir 'fixture-restart-log'
    if(-not [IO.File]::Exists($marker)){return 0}
    $rows=[IO.File]::ReadAllLines($marker)
    foreach($row in $rows) { Test-That ($row -ceq ($destVersion+'|'+$destVersion)) "Child read unexpected version or arguments: $row" }
    return $rows.Length
}
function Await-Restart($C) {
    $time=[Diagnostics.Stopwatch]::StartNew()
    while((Start-Count $C) -lt 1 -and $time.ElapsedMilliseconds -lt 7000){ Start-Sleep -Milliseconds 40 }
    Test-That ((Start-Count $C) -eq 1) 'Silent update must restart once with no arguments, observing new package and desktop runtime'
}
$variantPath=Join-Path $lab 'variants.json'
Put $variantPath (ConvertTo-Json -InputObject $variants -Depth 6)
$exe=Join-Path $lab 'JANUS-Setup.exe'
$null=Run $Python @($builder,'--repo',$repo,'--variants',$variantPath,'--out',$exe,'--label',$destVersion)
$pe=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
Test-That ($pe.ProductVersion -ceq $destVersion) ("Unexpected PE ProductVersion: " + $pe.ProductVersion)
Done ('Built one Windows PE with exact ProductVersion '+$destVersion+' from two Git baselines')

# Foreign live PID must not be killed, even if it points to another file named JANUS.exe.
$foreign=Join-Path $lab 'other copy/JANUS.exe'; $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($foreign))
[IO.File]::Copy($stub,$foreign)
foreach($exeName in @('JANUS.exe','other-name.exe')){
    $other=Join-Path ([IO.Path]::GetDirectoryName($foreign)) $exeName
    if(-not [IO.File]::Exists($other)){[IO.File]::Copy($stub,$other)}
    $c=$cases[0]
    $p=Proc $other @('30000',(Join-Path $lab 'foreign-finished'),(Join-Path $c.app 'package.json'),$c.v)
    try {
        $null=Run $exe @('/S',('/waitpid='+$p.Id),('/D='+$c.dir)) $false
        Test-That (-not $p.HasExited) 'Installer terminated or waited on an unrelated process'
        Image-State $c $false
    } finally {
        if(-not $p.HasExited){$p.Kill();$p.WaitForExit()}
        $p.Dispose()
    }
    Done ('Rejects unrelated active PID: '+$exeName)
}
foreach($bad in @('0','-1','not-a-pid')){
    $null=Run $exe @('/S',('/waitpid='+$bad),('/D='+$cases[0].dir)) $false
    Image-State $cases[0] $false
}
Start-Sleep -Milliseconds 300
Test-That ((Start-Count $cases[0]) -eq 0) 'A rejected PID started the selected executable'
Test-That (-not [IO.File]::Exists((Join-Path ([IO.Path]::GetDirectoryName($foreign)) 'fixture-restart-log'))) 'A rejected PID started the wrong executable'
Done 'Invalid PID never writes or restarts'
foreach($c in $cases){
    $null=Run $exe @('--dir',$c.dir,'--verify')
    Image-State $c $false
    $doneFile=Join-Path $lab ('natural-exit-'+$c.v)
    $p=Proc (Join-Path $c.dir 'JANUS.exe') @('1400',$doneFile,(Join-Path $c.app 'package.json'),$c.v)
    try {
        $null=Run $exe @('/S',('/waitpid='+$p.Id),('/D='+$c.dir))
        Test-That ($p.HasExited -and $p.ExitCode -eq 0 -and [IO.File]::ReadAllText($doneFile) -ceq 'natural-before-update') 'Failed to wait for natural target exit before writing'
    } finally {
        if(-not $p.HasExited){$p.Kill();$p.WaitForExit()}
        $p.Dispose()
    }
    Image-State $c $true
    Await-Restart $c
    Done ('Silent update waited for original, restarted once with both new versions, and preserved profiles: '+$c.v)
    $null=Run $exe @('--dir',$c.dir,'--verify')
    $null=Run $exe @('--dir',$c.dir,'--apply')
    Image-State $c $true
    $null=Run $exe @('--dir',$c.dir,'--rollback')
    $null=Run $exe @('--dir',$c.dir,'--rollback')
    $null=Run $exe @('--dir',$c.dir,'--verify')
    Image-State $c $false
    $null=Run $exe @('--dir',$c.dir,'--apply')
    Image-State $c $true
    $null=Run $exe @('--dir',$c.dir,'--rollback')
    Image-State $c $false
    Start-Sleep -Milliseconds 250
    Test-That ((Start-Count $c) -eq 1) 'Manual apply, verify, or rollback started the program'
    Done ('Manual actions never relaunched; exact original metadata restored: '+$c.v)
}
Write-Host "Passed: $($ok.Count). Offline fixtures retained: $lab"
