# Reuse a single STA only within one Computer turn. No commands, module
# paths or PowerShell expressions are accepted from the request stream.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = $utf8
$env:JANUS_OBSERVE_KEY = $null
$file = Join-Path $PSScriptRoot 'computer-uia.ps1'
$actions = @('list_windows', 'ui_tree', 'screen_target', 'resolve_element')
$names = @('Action','SubAction','RuntimeId','Hwnd','TargetPid','Title','Query','Selector',
           'MaxElements','MaxDepth','X','Y','W','H','AllWindows','Focus')

function Invoke-ProbeLine([string]$Line) {
    $number = 0
    try {
        if ($Line.Length -gt 65536) { throw 'length' }
        $request = ConvertFrom-Json -InputObject $Line
        if ($request.id -isnot [int] -and $request.id -isnot [long]) { throw 'id' }
        $number = $request.id
        $p = @{}
        foreach ($entry in $request.params.PSObject.Properties) {
            if ($entry.Name -cnotin $names) { throw 'parameter' }
            if ($entry.Name -cin 'Focus','AllWindows') {
                if ($entry.Value -isnot [bool]) { throw 'switch' }
            } elseif ($entry.Value -isnot [string]) { throw 'value' }
            $p[$entry.Name] = $entry.Value
        }
        if ($p.Action -cnotin $actions) { throw 'action' }
        if ($p.Action -ceq 'ui_tree' -and $p.SubAction -cin 'observe','observe_edit','observe_controls','observe_state' -and
                $request.key -is [string] -and $request.key -cmatch '\A[A-Za-z0-9+/]{43}=\z') {
            $env:JANUS_OBSERVE_KEY = $request.key
        }
        # Invoke in a child script scope. Rebinding the parameters each time
        # keeps defaults, switch presence, and the child script's locals isolated.
        $body = @(& $file @p)
        if ($body.Count -ne 1 -or $body[0] -isnot [string] -or
                $body[0] -notmatch '\A\{[^\r\n]*\}\z') { throw 'response' }
        $result = $body[0]
    } catch {
        $result = '{"ok":false,"error":"UI Automation 未返回有效结果"}'
    } finally {
        $env:JANUS_OBSERVE_KEY = $null
        $Error.Clear()
    }
    [Console]::Out.WriteLine('{"id":' + $number + ',"result":' + $result + '}')
    [Console]::Out.Flush()
}

# Using a separate StreamReader avoids Console.In's synchronized ReadLineAsync.
# The parent closes earlier on idle, cancellation or task completion.
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8, $false, 8192)
while ($true) {
    $read = $reader.ReadLineAsync()
    if (!$read.Wait(5000) -or $null -eq $read.Result) { break }
    Invoke-ProbeLine $read.Result
    $read = $null
}
