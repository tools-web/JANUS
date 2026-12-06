param([ValidateSet('status','recognize')][string]$Mode = 'status', [string]$InputPath, [string]$Language)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] > $null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] > $null
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] > $null
[Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime] > $null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] > $null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] > $null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] > $null
$languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
if ($Mode -eq 'status') {
    [pscustomobject]@{ available = ($languages.Count -gt 0); languages = $languages; maxImageDimension = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension; version = "Windows.Media.Ocr/$([Environment]::OSVersion.Version)"; confidence = $null } | ConvertTo-Json -Compress
    exit 0
}
if (-not [IO.Path]::IsPathRooted($InputPath) -or $InputPath.StartsWith('\\')) { throw 'An absolute local input path is required.' }
if ($languages -notcontains $Language) { throw 'Requested OCR language is not installed.' }
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
if (-not $asTask) { throw 'WinRT generic AsTask bridge is unavailable.' }
function Await-Operation($Operation, [Type]$ResultType) {
    $task = $script:asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    if (-not $task.Wait(15000)) { throw 'WinRT OCR operation exceeded 15 seconds.' }
    return $task.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($Language))
if (-not $engine) { throw 'Installed OCR engine could not be created.' }
$file = Await-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($InputPath)) ([Windows.Storage.StorageFile])
$stream = Await-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$bitmap = $null
try {
    $decoder = Await-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ($decoder.PixelWidth -gt 10000 -or $decoder.PixelHeight -gt 10000 -or ([long]$decoder.PixelWidth * [long]$decoder.PixelHeight) -gt 16000000) { throw 'OCR bitmap exceeds pixel limits.' }
    $bitmap = Await-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    if ($result.Text.Length -gt 80000) { throw 'OCR text exceeds output limit.' }
    $lines = @($result.Lines | ForEach-Object {
        [pscustomobject]@{ text = $_.Text; words = @($_.Words | ForEach-Object {
            [pscustomobject]@{ text = $_.Text; x = $_.BoundingRect.X; y = $_.BoundingRect.Y; width = $_.BoundingRect.Width; height = $_.BoundingRect.Height; confidence = $null }
        }) }
    })
    $words = @($lines | ForEach-Object { $_.words })
    if ($words.Count -gt 15000) { throw 'OCR word count exceeds output limit.' }
    [pscustomobject]@{ text = (@($result.Lines | ForEach-Object { $_.Text }) -join "`n"); lines = $lines; words = $words; confidence = $null; textAngle = $result.TextAngle; language = $engine.RecognizerLanguage.LanguageTag } | ConvertTo-Json -Depth 7 -Compress
} finally {
    if ($bitmap) { $bitmap.Dispose() }
    $stream.Dispose()
}
