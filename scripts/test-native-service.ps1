#requires -Version 7.0

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($IsWindows) {
    & (Join-Path $PSScriptRoot 'build-appcontainer-launcher.ps1')
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}

& node --test `
    (Join-Path $projectRoot 'native-service\test\service.test.mjs') `
    (Join-Path $projectRoot 'native-service\test\appcontainer.test.mjs')
exit $LASTEXITCODE
