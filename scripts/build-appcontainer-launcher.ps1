#requires -Version 7.0

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'The AppContainer launcher can only be built on Windows.'
}

$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$source = Join-Path $projectRoot 'native-service\sandbox\AppContainerLauncher.cs'
$outputRoot = Join-Path $projectRoot 'native-service\sandbox\bin'
$output = Join-Path $outputRoot 'AppContainerLauncher.exe'
$compiler = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe')
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not $compiler) {
    throw 'The Windows .NET Framework C# compiler (csc.exe) was not found.'
}

New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
& $compiler /nologo /target:exe /platform:x64 /optimize+ "/out:$output" $source
if ($LASTEXITCODE -ne 0) {
    throw "AppContainer launcher compilation failed with exit code $LASTEXITCODE."
}
Write-Output "AppContainer launcher ready: $output"
