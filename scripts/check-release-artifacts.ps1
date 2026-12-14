#requires -Version 7.0

[CmdletBinding()]
param(
    [string]$ReleaseRoot = (Join-Path $PSScriptRoot '..\release'),
    [string]$ProjectRoot = (Join-Path $PSScriptRoot '..'),
    [string]$PublisherName = $env:LFT_PUBLISHER_NAME,
    [string]$UpdateUrl = $env:LFT_UPDATE_URL,
    [string]$UpdateChannel = $(if ($env:LFT_UPDATE_CHANNEL) { $env:LFT_UPDATE_CHANNEL } else { 'latest' }),
    [switch]$WriteChecksums
)

function Get-FileDigests {
    param([Parameter(Mandatory)][string]$Path)

    $sha256 = [Security.Cryptography.IncrementalHash]::CreateHash(
        [Security.Cryptography.HashAlgorithmName]::SHA256
    )
    $sha512 = [Security.Cryptography.IncrementalHash]::CreateHash(
        [Security.Cryptography.HashAlgorithmName]::SHA512
    )
    $stream = [IO.File]::OpenRead($Path)
    $buffer = [byte[]]::new(1024 * 1024)
    try {
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $sha256.AppendData($buffer, 0, $read)
            $sha512.AppendData($buffer, 0, $read)
        }
        return [pscustomobject]@{
            Sha256 = [Convert]::ToHexString($sha256.GetHashAndReset()).ToLowerInvariant()
            Sha512Base64 = [Convert]::ToBase64String($sha512.GetHashAndReset())
        }
    }
    finally {
        $stream.Dispose()
        $sha256.Dispose()
        $sha512.Dispose()
    }
}

$ErrorActionPreference = 'Stop'
$projectPath = [IO.Path]::GetFullPath($ProjectRoot)
$releasePath = [IO.Path]::GetFullPath($ReleaseRoot)
$package = Get-Content -LiteralPath (Join-Path $projectPath 'package.json') -Raw |
    ConvertFrom-Json

if ([string]::IsNullOrWhiteSpace($PublisherName)) {
    throw 'LFT_PUBLISHER_NAME is required to verify release signatures.'
}
if ([string]::IsNullOrWhiteSpace($UpdateUrl)) {
    throw 'LFT_UPDATE_URL is required to verify release update metadata.'
}
$updateUri = [Uri]$UpdateUrl
if ($updateUri.Scheme -ne 'https' -or $updateUri.Host -in @('localhost', '127.0.0.1', '::1')) {
    throw 'LFT_UPDATE_URL must be a non-loopback HTTPS URL.'
}

$installerPattern = "local-file-toolbox-$($package.version)-*.exe"
$installers = @(
    Get-ChildItem -LiteralPath $releasePath -File -Filter $installerPattern |
        Where-Object { $_.Name -notmatch '(?i)uninstall' }
)
if ($installers.Count -ne 1) {
    throw "Expected exactly one installer matching $installerPattern, found $($installers.Count)."
}
$installer = $installers[0]
Write-Output "Release preflight: verifying Authenticode for $($installer.Name)"
$signature = Get-AuthenticodeSignature -LiteralPath $installer.FullName
if ($signature.Status -ne 'Valid') {
    throw "Installer Authenticode status is $($signature.Status), not Valid."
}
if ($null -eq $signature.SignerCertificate) {
    throw 'Installer has no signer certificate.'
}
if ($null -eq $signature.TimeStamperCertificate) {
    throw 'Installer signature is not RFC 3161 timestamped.'
}
$signerName = $signature.SignerCertificate.GetNameInfo(
    [Security.Cryptography.X509Certificates.X509NameType]::SimpleName,
    $false
)
if (
    $signerName -ne $PublisherName -and
    $signature.SignerCertificate.Subject -notlike "*$PublisherName*"
) {
    throw "Signer '$signerName' does not match publisher '$PublisherName'."
}

Write-Output "Release preflight: verifying update channel $UpdateChannel"
if ($UpdateChannel -notmatch '^[a-z0-9][a-z0-9._-]*$') {
    throw 'LFT_UPDATE_CHANNEL contains unsupported characters.'
}
$latestYmlPath = Join-Path $releasePath "$UpdateChannel.yml"
if (-not (Test-Path -LiteralPath $latestYmlPath -PathType Leaf)) {
    throw "release/$UpdateChannel.yml is missing."
}
$latestYml = Get-Content -LiteralPath $latestYmlPath -Raw
if ($latestYml -notmatch "(?m)^version:\s*$([regex]::Escape($package.version))\s*$") {
    throw "$UpdateChannel.yml does not declare version $($package.version)."
}
$fileMatch = [regex]::Match(
    $latestYml,
    '(?m)^\s*-\s*url:\s*(.+?)\s*$'
)
if (-not $fileMatch.Success) {
    throw "$UpdateChannel.yml does not contain an update file URL."
}
$updateFile = [Uri]::UnescapeDataString($fileMatch.Groups[1].Value.Trim())
if ([IO.Path]::GetFileName($updateFile) -ne $installer.Name) {
    throw "$UpdateChannel.yml points to '$updateFile', not '$($installer.Name)'."
}
$sha512Match = [regex]::Match($latestYml, '(?m)^\s*sha512:\s*(\S+)\s*$')
if (-not $sha512Match.Success) {
    throw "$UpdateChannel.yml does not contain a SHA-512 checksum."
}
$installerDigests = Get-FileDigests -Path $installer.FullName
if ($installerDigests.Sha512Base64 -ne $sha512Match.Groups[1].Value.Trim()) {
    throw "Installer SHA-512 does not match $UpdateChannel.yml."
}
if (-not (Test-Path -LiteralPath "$($installer.FullName).blockmap" -PathType Leaf)) {
    throw "Differential update blockmap is missing for $($installer.Name)."
}

Write-Output 'Release preflight: validating CycloneDX SBOM'
$sbomPath = Join-Path $releasePath "sbom\local-file-toolbox-$($package.version).cdx.json"
if (-not (Test-Path -LiteralPath $sbomPath -PathType Leaf)) {
    throw 'Merged release CycloneDX SBOM is missing.'
}
$sbom = Get-Content -LiteralPath $sbomPath -Raw | ConvertFrom-Json
if (
    $sbom.bomFormat -ne 'CycloneDX' -or
    $sbom.metadata.component.version -ne $package.version
) {
    throw 'Release SBOM format or version is invalid.'
}
if (@($sbom.components).Count -lt 300) {
    throw 'Release SBOM is unexpectedly incomplete.'
}
if (
    @(
        $sbom.components |
            Where-Object {
                $_.name -eq 'Local File Toolbox AppContainer launcher'
            }
    ).Count -ne 1
) {
    throw 'Release SBOM does not contain the AppContainer launcher.'
}

Write-Output 'Release preflight: validating release notices and licenses'
$noticePath = Join-Path $projectPath 'THIRD_PARTY_NOTICES.md'
$notices = Get-Content -LiteralPath $noticePath -Raw
$requiredNoticeTerms = @(
    'Electron',
    'qpdf',
    'pdfcpu',
    'pikepdf',
    'OCRmyPDF',
    'Tesseract',
    'libvips',
    'OpenCV',
    'Python'
)
foreach ($term in $requiredNoticeTerms) {
    if ($notices -notmatch [regex]::Escape($term)) {
        throw "THIRD_PARTY_NOTICES.md does not mention $term."
    }
}

$releaseDocuments = @('LICENSE', 'SOURCE.md', 'THIRD_PARTY_NOTICES.md')
foreach ($name in $releaseDocuments) {
    Copy-Item -LiteralPath (Join-Path $projectPath $name) -Destination (Join-Path $releasePath $name) -Force
}
$licenseSource = Join-Path $projectPath 'LICENSES'
$licenseTarget = Join-Path $releasePath 'LICENSES'
Get-ChildItem -LiteralPath $licenseSource -File -Recurse | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($licenseSource, $_.FullName)
    $destination = Join-Path $licenseTarget $relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $destination -Force
}

$checksumPath = Join-Path $releasePath 'SHA256SUMS.txt'
if ($WriteChecksums) {
    Write-Output 'Release preflight: writing checksum manifest'
    $checksumFiles = @(
        $installer
        Get-Item -LiteralPath "$($installer.FullName).blockmap"
        Get-Item -LiteralPath $latestYmlPath
        Get-Item -LiteralPath $sbomPath
        Get-Item -LiteralPath (Join-Path $releasePath "sbom\local-file-toolbox-$($package.version)-npm.cdx.json")
        Get-Item -LiteralPath (Join-Path $releasePath 'LICENSE')
        Get-Item -LiteralPath (Join-Path $releasePath 'SOURCE.md')
        Get-Item -LiteralPath (Join-Path $releasePath 'THIRD_PARTY_NOTICES.md')
        Get-ChildItem -LiteralPath $licenseTarget -File -Recurse
    )
    $sourceArchive = Get-Item -LiteralPath (Join-Path $releasePath "local-file-toolbox-source-$($package.version).zip") -ErrorAction SilentlyContinue
    if ($sourceArchive) {
        $checksumFiles += $sourceArchive
    }
    $lines = foreach ($file in $checksumFiles) {
        $hash = if ($file.FullName -eq $installer.FullName) {
            $installerDigests.Sha256
        }
        else {
            (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        $relative = [IO.Path]::GetRelativePath($releasePath, $file.FullName) -replace '\\', '/'
        "$hash  $relative"
    }
    [IO.File]::WriteAllText(
        $checksumPath,
        (($lines | Sort-Object) -join "`n") + "`n",
        [Text.UTF8Encoding]::new($false)
    )
}
if (-not (Test-Path -LiteralPath $checksumPath -PathType Leaf)) {
    throw 'release/SHA256SUMS.txt is missing.'
}

$report = [ordered]@{
    ok = $true
    version = $package.version
    installer = $installer.Name
    signer = $signerName
    timestamped = $true
    updateUrl = $UpdateUrl
    updateChannel = $UpdateChannel
    sbomComponents = @($sbom.components).Count
    checkedAt = [DateTimeOffset]::UtcNow.ToString('o')
}
$reportPath = Join-Path $releasePath 'release-preflight.json'
[IO.File]::WriteAllText(
    $reportPath,
    ($report | ConvertTo-Json -Depth 4) + "`n",
    [Text.UTF8Encoding]::new($false)
)
$report | Format-List | Out-String | Write-Output
