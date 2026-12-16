$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] > $null
$languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine -and $languages.Count) {
    [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime] > $null
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($languages[0]))
}

# Empty stdin probes the engine. Recognition accepts PNG bytes only, never a path.
$source = [IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($source)
    if ($source.Length -eq 0 -or -not $engine) {
        @{ available = [bool]$engine; languages = $languages } | ConvertTo-Json -Compress
        return
    }
    if ($source.Length -gt 8388608) { exit 1 }
    $source.Position = 0
    [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] > $null
    [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] > $null
    [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime] > $null
    [Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime] > $null
    [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime] > $null
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Wait-OcrResult($Operation, [Type]$ResultType) {
        $task = $script:asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
        if (-not $task.Wait(15000)) { throw 'OCR timed out.' }
        return $task.Result
    }

    $stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($source)
    $decode = [Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync([Windows.Graphics.Imaging.BitmapDecoder]::PngDecoderId, $stream)
    $decoder = Wait-OcrResult $decode ([Windows.Graphics.Imaging.BitmapDecoder])
    $edge = [Math]::Min(4096, [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
    if ($decoder.PixelWidth -gt $edge -or $decoder.PixelHeight -gt $edge -or
        ([long]$decoder.PixelWidth * $decoder.PixelHeight) -gt 8000000) { exit 1 }
    $pixels = $decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore)
    $bitmap = Wait-OcrResult $pixels ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-OcrResult ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $text = @($result.Lines | ForEach-Object { $_.Text }) -join "`n"
    $truncated = $text.Length -gt 8000
    if ($truncated) {
        $end = 8000
        if ([char]::IsHighSurrogate($text[$end - 1])) { $end-- }
        $text = $text.Substring(0, $end)
    }
    @{ text = $text; language = $engine.RecognizerLanguage.LanguageTag; truncated = $truncated } | ConvertTo-Json -Compress
} finally {
    foreach ($resource in @($bitmap, $stream, $source)) {
        if ($resource) { $resource.Dispose() }
    }
}
