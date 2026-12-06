param([ValidateSet('status','info','render')][string]$Mode = 'status', [string]$InputPath, [string]$OutputPath, [int]$Page = 1)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime] > $null
[Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime] > $null
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] > $null
[Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime] > $null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] > $null
[Windows.Foundation.IAsyncAction, Windows.Foundation, ContentType = WindowsRuntime] > $null
$script:asOperation = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$script:asAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and -not $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
} | Select-Object -First 1
if (-not $script:asOperation -or -not $script:asAction) { throw 'WinRT PDF async bridge is unavailable.' }
function Await-Operation($Operation, [Type]$ResultType) {
    $task = $script:asOperation.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    if (-not $task.Wait(30000)) { throw 'Windows PDF operation exceeded 30 seconds.' }
    return $task.Result
}
function Await-Action($Action) {
    $task = $script:asAction.Invoke($null, @($Action))
    if (-not $task.Wait(30000)) { throw 'Windows PDF render exceeded 30 seconds.' }
}
if ($Mode -eq 'status') {
    [pscustomobject]@{ available = $true; version = "Windows.Data.Pdf/$([Environment]::OSVersion.Version)" } | ConvertTo-Json -Compress
    exit 0
}
if (-not [IO.Path]::IsPathRooted($InputPath) -or $InputPath.StartsWith('\\')) { throw 'An absolute local PDF path is required.' }
if (-not [IO.File]::Exists($InputPath) -or (Get-Item -LiteralPath $InputPath).Length -gt 52428800) { throw 'PDF is missing or exceeds 50 MiB.' }
$file = Await-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($InputPath)) ([Windows.Storage.StorageFile])
$document = Await-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
if ($document.PageCount -gt 100000) { throw 'PDF page count exceeds the safety limit.' }
if ($Mode -eq 'info') {
    [pscustomobject]@{ pageCount = [int]$document.PageCount } | ConvertTo-Json -Compress
    exit 0
}
if (-not [IO.Path]::IsPathRooted($OutputPath) -or [IO.Path]::GetFullPath($OutputPath) -eq [IO.Path]::GetFullPath($InputPath) -or $OutputPath.StartsWith('\\')) { throw 'A distinct absolute local derived output path is required.' }
if ($Page -lt 1 -or $Page -gt $document.PageCount) { throw 'Requested PDF page is outside the document.' }
$pdfPage = $document.GetPage([uint32]($Page - 1))
$scale = [Math]::Min(1.0, 2400.0 / [Math]::Max($pdfPage.Size.Width, $pdfPage.Size.Height))
$width = [uint32][Math]::Max(1, [Math]::Round($pdfPage.Size.Width * $scale))
$height = [uint32][Math]::Max(1, [Math]::Round($pdfPage.Size.Height * $scale))
if ([long]$width * [long]$height -gt 16000000) { throw 'Rendered PDF page would exceed the pixel limit.' }
$options = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
$options.DestinationWidth = $width
$options.DestinationHeight = $height
$created = $false
$rendered = $false
$stream = $null
try {
    $reservation = [IO.FileStream]::new($OutputPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $reservation.Dispose()
    $created = $true
    $outputFile = Await-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($OutputPath)) ([Windows.Storage.StorageFile])
    $stream = Await-Operation ($outputFile.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
    $stream.Size = 0
    $null = Await-Action ($pdfPage.RenderToStreamAsync($stream, $options))
    if (-not (Await-Operation ($stream.FlushAsync()) ([bool]))) { throw 'Windows PDF output flush failed.' }
    $stream.Dispose(); $stream = $null
    $bytes = [IO.File]::ReadAllBytes($OutputPath)
    if ($bytes.Length -lt 24 -or $bytes.Length -gt 25165824 -or $bytes[0] -ne 137 -or $bytes[1] -ne 80 -or $bytes[2] -ne 78 -or $bytes[3] -ne 71) { throw 'Windows PDF renderer did not return a bounded PNG.' }
    $actualWidth = [uint32](([uint32]$bytes[16] -shl 24) -bor ([uint32]$bytes[17] -shl 16) -bor ([uint32]$bytes[18] -shl 8) -bor [uint32]$bytes[19])
    $actualHeight = [uint32](([uint32]$bytes[20] -shl 24) -bor ([uint32]$bytes[21] -shl 16) -bor ([uint32]$bytes[22] -shl 8) -bor [uint32]$bytes[23])
    if ($actualWidth -lt 1 -or $actualHeight -lt 1 -or $actualWidth -gt 10000 -or $actualHeight -gt 10000 -or [long]$actualWidth * [long]$actualHeight -gt 16000000) { throw 'Rendered PNG dimensions exceed the safety limit.' }
    $rendered = $true
    [pscustomobject]@{ width = $actualWidth; height = $actualHeight; bytes = $bytes.Length; version = "Windows.Data.Pdf/$([Environment]::OSVersion.Version)" } | ConvertTo-Json -Compress
}
finally {
    if ($stream) { $stream.Dispose() }
    if ($created -and -not $rendered -and [IO.File]::Exists($OutputPath)) { [IO.File]::Delete($OutputPath) }
}
