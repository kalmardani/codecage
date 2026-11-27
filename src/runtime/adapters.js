// Container runtime adapters behind one interface. Both runtimes are driven
// through their command line client with argument arrays, never a shell. The
// adapters differ only in the binary, the info format and how the info output
// is read (see detect.js). The run flags are shared and live in
// ../sandbox/argv.js.

export const RUNTIME_NAMES = ['docker', 'podman'];

// The runtime client needs to find its daemon, machine or remote context and,
// for podman, its rootless state. Nothing else from the user's environment is
// handed to it, so no API key or token in the host env can reach the client,
// let alone the container. Matching is case insensitive for Windows.
const CLIENT_ENV = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
  'TEMP', 'TMP', 'TMPDIR', 'USER', 'LOGNAME', 'USERNAME', 'LANG', 'LC_ALL',
  'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'DBUS_SESSION_BUS_ADDRESS',
  'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'DOCKER_API_VERSION',
  'CONTAINER_HOST', 'CONTAINER_SSHKEY', 'CONTAINER_CONNECTION', 'CONTAINERS_CONF', 'CONTAINERS_STORAGE_CONF',
  'CONTAINERS_REGISTRIES_CONF', 'REGISTRY_AUTH_FILE', 'SSH_AUTH_SOCK',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
];

export function clientEnv(env = process.env) {
  const allowed = new Set(CLIENT_ENV);
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && allowed.has(k.toUpperCase())) out[k] = v;
  }
  return out;
}

const BIN_RE = /^[^\0\r\n]{1,4096}$/;

/**
 * @param {'docker'|'podman'} name
 * @param {object} [env]
 */
export function createAdapter(name, env = process.env) {
  if (!RUNTIME_NAMES.includes(name)) throw new Error(`unknown runtime "${name}", expected docker or podman`);
  const override = name === 'docker' ? env.CODECAGE_DOCKER_BIN : env.CODECAGE_PODMAN_BIN;
  const bin = override && BIN_RE.test(override) ? override : name;
  return Object.freeze({
    name,
    bin,
    versionArgs: () => ['--version'],
    infoArgs: () => (name === 'docker' ? ['info', '--format', '{{json .}}'] : ['info', '--format', 'json']),
    killArgs: (container) => ['kill', container],
    removeArgs: (container) => ['rm', '-f', container],
    imageInspectArgs: (ref) => ['image', 'inspect', '--format', '{{.Id}}', ref],
    pullArgs: (ref) => ['pull', '--quiet', ref],
    listArgs: () => ['ps', '-a', '--filter', 'label=codecage=1', '--format', '{{.Names}}'],
  });
}
