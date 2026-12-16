param(
    [switch]$Test
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
if (-not (Test-Path (Join-Path $framework 'csc.exe'))) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319'
}
$csc = Join-Path $framework 'csc.exe'
if (-not (Test-Path $csc)) {
    throw 'The built-in .NET Framework C# compiler (csc.exe) was not found.'
}

$sources = @(Get-ChildItem (Join-Path $root 'src') -Filter '*.cs' | Sort-Object Name | ForEach-Object { $_.FullName })
if ($sources.Count -eq 0) { throw 'No source files found under src.' }

$references = @(
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Security.dll'
)

function Invoke-Csc {
    param([string]$OutputPath, [string[]]$Extra)
    $outDir = Split-Path -Parent $OutputPath
    if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
    $cscArgs = @(
        '/nologo',
        '/target:exe',
        '/optimize+',
        '/warn:4',
        '/platform:anycpu',
        "/out:$OutputPath"
    ) + $references + $Extra + $sources
    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
    $item = Get-Item $OutputPath
    $hash = (Get-FileHash -Algorithm SHA256 -Path $OutputPath).Hash.ToLowerInvariant()
    Write-Output ("Built {0} ({1} bytes, sha256 {2})" -f $item.FullName, $item.Length, $hash)
}

$installer = Join-Path (Join-Path $root 'out') 'install.exe'
Invoke-Csc -OutputPath $installer -Extra @()

if ($Test) {
    $testHost = Join-Path (Join-Path (Join-Path $root 'out') 'test') 'test-host.exe'
    Invoke-Csc -OutputPath $testHost -Extra @('/define:MODELVOYAGE_TEST')
}
