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
$layout = $env:JANUS_OCR_LAYOUT -eq '1'
# An installed Chinese recognizer handles both Han characters and Latin UI labels.
# Keep the user's preferred engine for standalone text extraction.
if ($layout -and $engine -and $engine.RecognizerLanguage.LanguageTag -like 'en-*') {
    $mixed = $languages | Where-Object { $_ -like 'zh-*' } | Select-Object -First 1
    if ($mixed) {
        [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime] > $null
        $alternate = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($mixed))
        if ($alternate) { $engine = $alternate }
    }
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
    if ($layout) {
        # Bound the wire format independently from the PNG. Only emit whole lines
        # and flag partial results so missing duplicate labels cannot look unique.
        $lines = [Collections.Generic.List[object]]::new()
        $truncated = $false
        $wordCount = $charCount = $wordChars = 0
        foreach ($line in $result.Lines) {
            $charCount += $line.Text.Length
            if ($lines.Count -ge 512 -or $charCount -gt 8000) {
                $truncated = $true
                break
            }
            $words = [Collections.Generic.List[object]]::new()
            foreach ($word in $line.Words) {
                $wordCount++
                $wordChars += $word.Text.Length
                if ($wordCount -gt 2048 -or $wordChars -gt 8000) { $truncated = $true; break }
                $box = $word.BoundingRect
                $words.Add(@{ text = $word.Text; x = $box.X; y = $box.Y; width = $box.Width; height = $box.Height })
            }
            if ($truncated) { break }
            $lines.Add(@{ text = $line.Text; words = $words.ToArray() })
        }
        @{
            width = $bitmap.PixelWidth; height = $bitmap.PixelHeight; lines = $lines.ToArray()
            angle = $result.TextAngle; truncated = $truncated
        } | ConvertTo-Json -Compress -Depth 7
        return
    }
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
