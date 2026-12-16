$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$inputStream = [Console]::OpenStandardInput()
$source = [IO.MemoryStream]::new()
$destination = [IO.MemoryStream]::new()
try {
    $inputStream.CopyTo($source)
    if ($source.Length -gt 3932160) { exit 1 }
    $source.Position = 0
    $image = [System.Drawing.Image]::FromStream($source, $false, $true)
    if ($image.Width -gt 8192 -or $image.Height -gt 8192 -or $image.Width * $image.Height -gt 16000000) { exit 1 }
    $factor = [Math]::Min(1.0, 2000.0 / [Math]::Max($image.Width, $image.Height))
    $width = [Math]::Max(1, [int]($image.Width * $factor))
    $height = [Math]::Max(1, [int]($image.Height * $factor))
    $canvas = [Drawing.Bitmap]::new($width, $height)
    $g = [Drawing.Graphics]::FromImage($canvas)
    $g.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($image, 0, 0, $width, $height)
    $canvas.Save($destination, [Drawing.Imaging.ImageFormat]::Png)
    if ($destination.Length -gt 3866624) {
        $destination.SetLength(0)
        $g.Clear([Drawing.Color]::White)
        $g.DrawImage($image, 0, 0, $width, $height)
        $canvas.Save($destination, [Drawing.Imaging.ImageFormat]::Jpeg)
    }
    if ($destination.Length -gt 3866624) { exit 1 }
    $destination.WriteTo([Console]::OpenStandardOutput())
} finally {
    foreach ($resource in @($g, $canvas, $image, $destination, $source, $inputStream)) {
        if ($resource) { $resource.Dispose() }
    }
}
