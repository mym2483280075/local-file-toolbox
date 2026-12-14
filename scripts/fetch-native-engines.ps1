#requires -Version 7.0

[CmdletBinding()]
param(
    [switch]$Refresh,
    [string]$PythonExe,
    [string]$SevenZipExe
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$ManifestPath = Join-Path $ProjectRoot 'native-service/engines.json'
$EngineRoot = Join-Path $ProjectRoot 'native-service/engines'
$PlatformKey = 'win32-x64'

if (-not $IsWindows) {
    throw 'The initial native engine downloader currently targets Windows x64 only.'
}
if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw "Unsupported Windows architecture: $([Runtime.InteropServices.RuntimeInformation]::OSArchitecture)"
}

function Invoke-ManagedDownload {
    param(
        [Parameter(Mandatory)]
        [string]$Uri,
        [Parameter(Mandatory)]
        [string]$OutFile
    )

    $curl = Get-Command curl.exe -ErrorAction Stop
    & $curl.Source `
        --fail `
        --location `
        --silent `
        --show-error `
        --retry 3 `
        --retry-delay 2 `
        --connect-timeout 20 `
        --max-time 900 `
        --output $OutFile `
        $Uri
    if ($LASTEXITCODE -ne 0) {
        throw "Download failed with curl exit code $LASTEXITCODE`: $Uri"
    }
}

function Remove-VerifiedTempDirectory {
    param(
        [Parameter(Mandatory)]
        [string]$Path,
        [Parameter(Mandatory)]
        [string]$TempBase
    )

    $resolvedPath = [IO.Path]::GetFullPath($Path)
    $resolvedBase = [IO.Path]::GetFullPath($TempBase)
    if (-not $resolvedPath.StartsWith($resolvedBase, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to remove temporary path outside the temp root: $resolvedPath"
    }
    if (-not (Split-Path -Leaf $resolvedPath).StartsWith('lft-engine-')) {
        throw "Refusing to remove unexpected temporary directory: $resolvedPath"
    }
    if (Test-Path -LiteralPath $resolvedPath) {
        Remove-Item -LiteralPath $resolvedPath -Recurse -Force
    }
}

function Remove-VerifiedEngineDirectory {
    param(
        [Parameter(Mandatory)]
        [string]$Path,
        [Parameter(Mandatory)]
        [string[]]$AllowedLeafNames
    )

    $resolvedPath = [IO.Path]::GetFullPath($Path)
    $resolvedRoot = [IO.Path]::GetFullPath($EngineRoot)
    if (-not $resolvedPath.StartsWith($resolvedRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to remove engine path outside the engine root: $resolvedPath"
    }
    if ((Split-Path -Leaf $resolvedPath) -notin $AllowedLeafNames) {
        throw "Refusing to remove unexpected engine path: $resolvedPath"
    }
    if (Test-Path -LiteralPath $resolvedPath) {
        Remove-Item -LiteralPath $resolvedPath -Recurse -Force
    }
}

function Get-7ZipExecutable {
    param([string]$ExplicitPath)

    $candidates = @()
    if ($ExplicitPath) {
        $candidates += $ExplicitPath
    }
    $command = Get-Command 7z -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        $candidates += $command.Source
    }
    if ($env:AI_ROOT) {
        $candidates += Join-Path $env:AI_ROOT 'tools/7-Zip/7z.exe'
    }
    if ($env:ProgramFiles) {
        $candidates += Join-Path $env:ProgramFiles '7-Zip/7z.exe'
    }

    foreach ($candidate in $candidates | Select-Object -Unique) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return [IO.Path]::GetFullPath($candidate)
        }
    }
    throw '7-Zip was not found. Install 7-Zip or pass -SevenZipExe <path>.'
}

function Expand-GzipFile {
    param(
        [Parameter(Mandatory)]
        [string]$Source,
        [Parameter(Mandatory)]
        [string]$Destination
    )

    $parent = Split-Path -Parent $Destination
    if ($parent) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $input = [IO.File]::OpenRead($Source)
    try {
        $gzip = [IO.Compression.GZipStream]::new(
            $input,
            [IO.Compression.CompressionMode]::Decompress
        )
        try {
            $output = [IO.File]::Open(
                $Destination,
                [IO.FileMode]::Create,
                [IO.FileAccess]::Write,
                [IO.FileShare]::None
            )
            try {
                $gzip.CopyTo($output)
            }
            finally {
                $output.Dispose()
            }
        }
        finally {
            $gzip.Dispose()
        }
    }
    finally {
        $input.Dispose()
    }
}

function Test-LanguageAssets {
    param(
        [Parameter(Mandatory)]
        [string]$Destination,
        [object[]]$LanguageAssets
    )

    foreach ($asset in $LanguageAssets) {
        $target = Join-Path $Destination ([string]$asset.destination)
        if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
            return $false
        }
        $expected = ([string]$asset.uncompressedSha256).ToLowerInvariant()
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
        if ($actual -ne $expected) {
            return $false
        }
    }
    return $true
}

function Test-TesseractLanguageList {
    param(
        [Parameter(Mandatory)]
        [string]$Executable,
        [Parameter(Mandatory)]
        [string]$Destination,
        [object[]]$LanguageAssets
    )

    $previousTessdataPrefix = $env:TESSDATA_PREFIX
    try {
        $env:TESSDATA_PREFIX = Join-Path $Destination 'tessdata'
        $availableLanguages = & $Executable --list-langs 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) {
            return $false
        }
        foreach ($asset in $LanguageAssets) {
            $language = [IO.Path]::GetFileNameWithoutExtension($asset.destination)
            if ($availableLanguages -notmatch "(?m)^\s*$([regex]::Escape($language))\s*$") {
                return $false
            }
        }
        return $true
    }
    finally {
        $env:TESSDATA_PREFIX = $previousTessdataPrefix
    }
}

$Manifest = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
$Summaries = @()

foreach ($engineProperty in $Manifest.engines.PSObject.Properties) {
    $engineName = $engineProperty.Name
    $engineSpec = $engineProperty.Value
    $platformEntry = $engineSpec.platforms.$PlatformKey
    if (-not $platformEntry) {
        throw "No $PlatformKey package is declared for $engineName."
    }

    $destination = Join-Path $EngineRoot $PlatformKey
    $destination = Join-Path $destination $engineName
    $executablePath = Join-Path $destination $platformEntry.executable
    $expectedExecutableHash = ([string]$platformEntry.executableSha256).ToLowerInvariant()

    if (-not $Refresh -and (Test-Path -LiteralPath $executablePath)) {
        $currentHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $executablePath).Hash.ToLowerInvariant()
        $languageAssets = @()
        if ($platformEntry.languageAssets) {
            $languageAssets = @($platformEntry.languageAssets)
        }
        $languageAssetsValid = Test-LanguageAssets -Destination $destination -LanguageAssets $languageAssets
        if ($languageAssetsValid -and $languageAssets.Count -gt 0) {
            $languageAssetsValid = Test-TesseractLanguageList `
                -Executable $executablePath `
                -Destination $destination `
                -LanguageAssets $languageAssets
        }
        if ($currentHash -eq $expectedExecutableHash -and $languageAssetsValid) {
            $Summaries += [pscustomobject]@{
                Engine = $engineName
                Version = $engineSpec.version
                Action = 'verified-existing'
                Executable = $executablePath
                Sha256 = $currentHash
            }
            continue
        }
    }

    $tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $tempRoot = Join-Path $tempBase ("lft-engine-{0}-{1}" -f $engineName, [guid]::NewGuid().ToString('N'))
    $archivePath = Join-Path $tempRoot 'engine.zip'
    $extractPath = Join-Path $tempRoot 'extract'

    try {
        New-Item -ItemType Directory -Path $tempRoot | Out-Null
        New-Item -ItemType Directory -Path $extractPath | Out-Null

        if ($platformEntry.installer -eq 'embedded-python') {
            $sourcePython = $PythonExe
            if (-not $sourcePython) {
                $sourcePython = (Get-Command python -ErrorAction Stop).Source
            }
            $pythonInfo = & $sourcePython -c "import platform, sys; print('.'.join(map(str, sys.version_info[:3]))); print(platform.architecture()[0])"
            if ($LASTEXITCODE -ne 0 -or $pythonInfo[0] -ne $platformEntry.pythonVersion -or $pythonInfo[1] -ne '64bit') {
                throw "$engineName requires Python $($platformEntry.pythonVersion) 64-bit. Found: $($pythonInfo -join ', ')"
            }

            $archivePath = Join-Path $tempRoot 'python-embed.zip'
            Invoke-ManagedDownload -Uri $platformEntry.archiveUrl -OutFile $archivePath
            $archiveHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
            $expectedArchiveHash = ([string]$platformEntry.archiveSha256).ToLowerInvariant()
            if ($archiveHash -ne $expectedArchiveHash) {
                throw "Python embed archive SHA-256 mismatch. Expected $expectedArchiveHash, got $archiveHash."
            }

            $runtimeSource = Join-Path $extractPath 'runtime'
            Expand-Archive -LiteralPath $archivePath -DestinationPath $runtimeSource -Force
            $sitePackages = Join-Path $runtimeSource 'Lib/site-packages'
            New-Item -ItemType Directory -Path $sitePackages -Force | Out-Null

            $env:PYTHONUTF8 = '1'
            if ($platformEntry.wheelUrl) {
                $wheelPath = Join-Path $tempRoot (($platformEntry.wheelUrl -split '/')[-1])
                Invoke-ManagedDownload -Uri $platformEntry.wheelUrl -OutFile $wheelPath
                $wheelHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $wheelPath).Hash.ToLowerInvariant()
                $expectedWheelHash = ([string]$platformEntry.wheelSha256).ToLowerInvariant()
                if ($wheelHash -ne $expectedWheelHash) {
                    throw "$engineName wheel SHA-256 mismatch. Expected $expectedWheelHash, got $wheelHash."
                }

                $requirements = foreach ($requirement in $platformEntry.requirements.PSObject.Properties) {
                    if ($requirement.Name -ne $engineName) {
                        "$($requirement.Name)==$($requirement.Value)"
                    }
                }
                & $sourcePython -m pip install --disable-pip-version-check --no-cache-dir --ignore-installed --only-binary=:all: --target $sitePackages $wheelPath @requirements
            }
            elseif ($platformEntry.requirementsFile) {
                $requirementsPath = Join-Path $ProjectRoot $platformEntry.requirementsFile
                if (-not (Test-Path -LiteralPath $requirementsPath -PathType Leaf)) {
                    throw "Requirements lock file was not found: $requirementsPath"
                }
                & $sourcePython -m pip install --disable-pip-version-check --no-cache-dir --ignore-installed --only-binary=:all: --require-hashes --target $sitePackages -r $requirementsPath
            }
            else {
                throw "$engineName has no managed Python package source."
            }
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to install $engineName into the embedded Python runtime."
            }

            $pthFile = Get-ChildItem -LiteralPath $runtimeSource -File -Filter 'python*._pth' | Select-Object -First 1
            if (-not $pthFile) {
                throw 'Embedded Python ._pth file was not found.'
            }
            Set-Content -LiteralPath $pthFile.FullName -Encoding ascii -Value @(
                $pthFile.Name.Replace('._pth', '.zip')
                '.'
                'Lib\site-packages'
                'import site'
            )

            $runtimeDestination = Join-Path $destination 'runtime'
            Remove-VerifiedEngineDirectory -Path $runtimeDestination -AllowedLeafNames @('runtime')
            New-Item -ItemType Directory -Path $destination -Force | Out-Null
            Copy-Item -Path $runtimeSource -Destination $runtimeDestination -Recurse

            $legacyVenv = Join-Path $destination '.venv'
            if (Test-Path -LiteralPath $legacyVenv) {
                Remove-VerifiedEngineDirectory -Path $legacyVenv -AllowedLeafNames @('.venv')
            }

            if (-not (Test-Path -LiteralPath $executablePath)) {
                throw "Expected executable was not found after installation: $executablePath"
            }
            $installedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $executablePath).Hash.ToLowerInvariant()
            if ($installedHash -ne $expectedExecutableHash) {
                throw "$engineName executable SHA-256 mismatch. Expected $expectedExecutableHash, got $installedHash."
            }
            $verificationArgs = @()
            foreach ($prefixArg in @($engineSpec.prefixArgs)) {
                if ([string]$prefixArg -like '{module}/*') {
                    $verificationArgs += Join-Path $ProjectRoot ('native-service/' + ([string]$prefixArg).Substring(9))
                }
                else {
                    $verificationArgs += [string]$prefixArg
                }
            }
            $verificationArgs += @($engineSpec.versionArgs)
            $installedVersion = & $executablePath @verificationArgs 2>&1 | Select-Object -First 1
            if ($LASTEXITCODE -ne 0 -or ([string]$installedVersion).Trim() -ne $engineSpec.version) {
                throw "$engineName verification failed. Reported: $installedVersion"
            }

            $Summaries += [pscustomobject]@{
                Engine = $engineName
                Version = $engineSpec.version
                Action = 'embedded-python-verified'
                Executable = $executablePath
                Sha256 = $installedHash
            }
            continue
        }

        if ($platformEntry.installer -eq 'sevenzip') {
            $sevenZip = Get-7ZipExecutable -ExplicitPath $SevenZipExe
            $archivePath = Join-Path $tempRoot "$engineName-installer.exe"
            Invoke-ManagedDownload -Uri $platformEntry.archiveUrl -OutFile $archivePath

            $archiveHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
            $expectedArchiveHash = ([string]$platformEntry.archiveSha256).ToLowerInvariant()
            if ($archiveHash -ne $expectedArchiveHash) {
                throw "$engineName archive SHA-256 mismatch. Expected $expectedArchiveHash, got $archiveHash."
            }

            & $sevenZip x -y "-o$extractPath" $archivePath | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "$engineName archive extraction failed with 7-Zip exit code $LASTEXITCODE."
            }

            $extractedExecutable = Join-Path $extractPath $platformEntry.executable
            if (-not (Test-Path -LiteralPath $extractedExecutable -PathType Leaf)) {
                throw "Expected executable was not found after extraction: $extractedExecutable"
            }

            Remove-VerifiedEngineDirectory -Path $destination -AllowedLeafNames @($engineName)
            New-Item -ItemType Directory -Path $destination -Force | Out-Null
            Copy-Item -LiteralPath $extractedExecutable -Destination $destination -Force
            Get-ChildItem -LiteralPath $extractPath -File -Filter '*.dll' |
                Copy-Item -Destination $destination -Force

            $extractedTessdata = Join-Path $extractPath 'tessdata'
            $managedTessdata = Join-Path $destination 'tessdata'
            if (Test-Path -LiteralPath $extractedTessdata -PathType Container) {
                New-Item -ItemType Directory -Path $managedTessdata -Force | Out-Null
                Copy-Item -Path (Join-Path $extractedTessdata '*') -Destination $managedTessdata -Recurse -Force
            }
            $extractedDocs = Join-Path $extractPath 'doc'
            if (Test-Path -LiteralPath $extractedDocs -PathType Container) {
                Copy-Item -LiteralPath $extractedDocs -Destination $destination -Recurse -Force
            }

            $languageAssets = @($platformEntry.languageAssets)
            foreach ($asset in $languageAssets) {
                $source = Join-Path $ProjectRoot $asset.source
                if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
                    throw "Missing OCR language source: $source"
                }
                $sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash.ToLowerInvariant()
                $expectedSourceHash = ([string]$asset.sha256).ToLowerInvariant()
                if ($sourceHash -ne $expectedSourceHash) {
                    throw "OCR language archive SHA-256 mismatch for $source."
                }
                $target = Join-Path $destination $asset.destination
                Expand-GzipFile -Source $source -Destination $target
                $targetHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
                if ($targetHash -ne ([string]$asset.uncompressedSha256).ToLowerInvariant()) {
                    throw "Expanded OCR language SHA-256 mismatch for $target."
                }
            }

            if (-not (Test-Path -LiteralPath $executablePath -PathType Leaf)) {
                throw "Expected executable was not found after extraction: $executablePath"
            }
            $installedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $executablePath).Hash.ToLowerInvariant()
            if ($installedHash -ne $expectedExecutableHash) {
                throw "$engineName executable SHA-256 mismatch. Expected $expectedExecutableHash, got $installedHash."
            }

            $previousTessdataPrefix = $env:TESSDATA_PREFIX
            try {
                $env:TESSDATA_PREFIX = $managedTessdata
                $installedVersion = & $executablePath @($engineSpec.versionArgs) 2>&1 | Out-String
                if ($LASTEXITCODE -ne 0 -or $installedVersion -notmatch [regex]::Escape($engineSpec.version)) {
                    throw "$engineName verification failed. Reported: $installedVersion"
                }
                if (-not (Test-TesseractLanguageList -Executable $executablePath -Destination $destination -LanguageAssets $languageAssets)) {
                    throw "$engineName did not report all bundled languages."
                }
            }
            finally {
                $env:TESSDATA_PREFIX = $previousTessdataPrefix
            }

            $Summaries += [pscustomobject]@{
                Engine = $engineName
                Version = $engineSpec.version
                Action = 'sevenzip-extracted-and-verified'
                Executable = $executablePath
                Sha256 = $installedHash
            }
            continue
        }

        Invoke-ManagedDownload -Uri $platformEntry.archiveUrl -OutFile $archivePath

        $archiveHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
        $expectedArchiveHash = ([string]$platformEntry.archiveSha256).ToLowerInvariant()
        if ($archiveHash -ne $expectedArchiveHash) {
            throw "$engineName archive SHA-256 mismatch. Expected $expectedArchiveHash, got $archiveHash."
        }

        Expand-Archive -LiteralPath $archivePath -DestinationPath $extractPath -Force
        New-Item -ItemType Directory -Path $destination -Force | Out-Null
        Copy-Item -Path (Join-Path $extractPath '*') -Destination $destination -Recurse -Force

        if (-not (Test-Path -LiteralPath $executablePath)) {
            throw "Expected executable was not found after extraction: $executablePath"
        }
        $installedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $executablePath).Hash.ToLowerInvariant()
        if ($installedHash -ne $expectedExecutableHash) {
            throw "$engineName executable SHA-256 mismatch. Expected $expectedExecutableHash, got $installedHash."
        }

        $Summaries += [pscustomobject]@{
            Engine = $engineName
            Version = $engineSpec.version
            Action = 'downloaded-and-verified'
            Executable = $executablePath
            Sha256 = $installedHash
        }
    }
    finally {
        Remove-VerifiedTempDirectory -Path $tempRoot -TempBase $tempBase
    }
}

$Summaries | Format-Table -AutoSize
