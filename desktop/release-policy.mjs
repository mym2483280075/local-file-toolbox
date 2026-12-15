const DEFAULT_PFX_TIMESTAMP_SERVER = 'http://timestamp.digicert.com';
const DEFAULT_AZURE_TIMESTAMP_SERVER = 'http://timestamp.acs.microsoft.com';

export function validateUpdateUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error('LFT_UPDATE_URL must be an absolute HTTPS URL.');
  }
  if (url.protocol !== 'https:') {
    throw new Error('LFT_UPDATE_URL must use HTTPS.');
  }
  if (url.username || url.password) {
    throw new Error('LFT_UPDATE_URL must not contain embedded credentials.');
  }
  if (url.search || url.hash) {
    throw new Error(
      'LFT_UPDATE_URL must be a clean base URL without query or fragment.'
    );
  }
  if (isLoopbackHostname(url.hostname)) {
    throw new Error('LFT_UPDATE_URL must not point at a loopback host.');
  }
  return `${url.href.replace(/\/+$/, '')}/`;
}

function isLoopbackHostname(hostname) {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '');
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '::1' ||
    normalized === '::' ||
    normalized === '0.0.0.0' ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized) ||
    /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(normalized)
  );
}

export function resolveSigningMode(env = process.env) {
  const requested = env.LFT_SIGN_MODE?.trim().toLowerCase();
  if (requested) {
    if (!['pfx', 'azure'].includes(requested)) {
      throw new Error('LFT_SIGN_MODE must be either "pfx" or "azure".');
    }
    return requested;
  }
  if (
    env.AZURE_TRUSTED_SIGNING_ACCOUNT ||
    env.AZURE_TRUSTED_SIGNING_PROFILE ||
    env.AZURE_TRUSTED_SIGNING_ENDPOINT
  ) {
    return 'azure';
  }
  return 'pfx';
}

export function buildReleaseConfig(baseConfig, env = process.env) {
  const updateUrl = validateUpdateUrl(env.LFT_UPDATE_URL);
  const signMode = resolveSigningMode(env);
  const publisherName = requireValue(env.LFT_PUBLISHER_NAME, 'publisherName');
  const updateChannel = env.LFT_UPDATE_CHANNEL?.trim() || 'latest';
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(updateChannel)) {
    throw new Error('LFT_UPDATE_CHANNEL contains unsupported characters.');
  }

  const config = structuredClone(baseConfig);
  config.productName =
    env.LFT_PRODUCT_NAME?.trim() || config.productName || '文件工具箱';
  config.forceCodeSigning = true;
  config.afterSign = 'scripts/after-sign-update-engine-hashes.mjs';
  config.files = [
    'desktop/runtime/main.mjs',
    'desktop/runtime/preload.cjs',
    'package.json',
    '!node_modules/**/*',
  ];
  config.extraResources = [
    ...(config.extraResources ?? []),
    {
      from: 'release/sbom',
      to: 'sbom',
    },
  ];
  config.publish = [
    {
      provider: 'generic',
      url: updateUrl,
      channel: updateChannel,
      publishAutoUpdate: true,
    },
  ];
  config.nsis = {
    ...(config.nsis ?? {}),
    differentialPackage: true,
  };

  if (signMode === 'azure') {
    const azure = {
      endpoint: requireValue(
        env.AZURE_TRUSTED_SIGNING_ENDPOINT,
        'AZURE_TRUSTED_SIGNING_ENDPOINT'
      ),
      codeSigningAccountName: requireValue(
        env.AZURE_TRUSTED_SIGNING_ACCOUNT,
        'AZURE_TRUSTED_SIGNING_ACCOUNT'
      ),
      certificateProfileName: requireValue(
        env.AZURE_TRUSTED_SIGNING_PROFILE,
        'AZURE_TRUSTED_SIGNING_PROFILE'
      ),
      publisherName,
      fileDigest: 'SHA256',
      timestampDigest: 'SHA256',
      timestampRfc3161:
        env.LFT_TIMESTAMP_SERVER?.trim() || DEFAULT_AZURE_TIMESTAMP_SERVER,
    };
    config.win = {
      ...(config.win ?? {}),
      azureSignOptions: azure,
    };
  } else {
    const link = env.WIN_CSC_LINK || env.CSC_LINK;
    if (!link) {
      throw new Error('PFX signing requires WIN_CSC_LINK or CSC_LINK.');
    }
    config.win = {
      ...(config.win ?? {}),
      signtoolOptions: {
        ...(config.win?.signtoolOptions ?? {}),
        publisherName,
        rfc3161TimeStampServer:
          env.LFT_TIMESTAMP_SERVER?.trim() || DEFAULT_PFX_TIMESTAMP_SERVER,
        signingHashAlgorithms: ['sha256'],
      },
    };
  }

  return config;
}

export function withStagingPercentage(latestYaml, percentage) {
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
    throw new Error('Staging percentage must be an integer from 0 to 100.');
  }
  const newline = latestYaml.includes('\r\n') ? '\r\n' : '\n';
  const lines = latestYaml.replace(/^\uFEFF/, '').split(/\r?\n/);
  const versionIndex = lines.findIndex((line) => /^version:\s*\S+/.test(line));
  if (versionIndex < 0) {
    throw new Error('latest.yml does not contain a top-level version field.');
  }
  const withoutPrevious = lines.filter(
    (line) => !/^stagingPercentage:\s*\d+\s*$/.test(line)
  );
  withoutPrevious.splice(
    versionIndex + 1,
    0,
    `stagingPercentage: ${percentage}`
  );
  return withoutPrevious.join(newline).replace(/(?:\r?\n)*$/, newline);
}

function requireValue(value, name) {
  const resolved = value?.trim();
  if (!resolved) {
    throw new Error(`${name} is required for a signed release.`);
  }
  return resolved;
}
