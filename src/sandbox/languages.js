// Languages and their pinned images. Each image is referenced by its
// multi platform index digest, so a moved tag upstream cannot change what runs.
// The tag is kept for people reading the table; the runtime gets `repo@digest`.
// The digests were read from the registry on 2026-11-27 and cover at least
// linux/amd64 and linux/arm64. To update, read the new index digest for the
// tag (for example with `docker buildx imagetools inspect <repo>:<tag>`), put
// it here, and let CI run the attack suite against it.

export const LANGUAGES = Object.freeze({
  python: Object.freeze({
    repo: 'docker.io/library/python',
    tag: '3.14.10-alpine3.24',
    digest: 'sha256:5862d971d1f0ae26b258cefa4e893556b1d3aba81bd2ff30888704ad378bab67',
    file: 'main.py',
    // -u unbuffered so output survives a kill, -B no bytecode files.
    command: ['python3', '-u', '-B', 'main.py'],
    extensions: ['.py'],
  }),
  node: Object.freeze({
    repo: 'docker.io/library/node',
    tag: '24.22.3-alpine3.24',
    digest: 'sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5',
    file: 'main.js',
    command: ['node', 'main.js'],
    extensions: ['.js', '.mjs', '.cjs'],
  }),
  sh: Object.freeze({
    repo: 'docker.io/library/alpine',
    tag: '3.24.4',
    digest: 'sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf',
    file: 'main.sh',
    command: ['sh', 'main.sh'],
    extensions: ['.sh'],
  }),
});

export const LANGUAGE_NAMES = Object.keys(LANGUAGES);

/** The reference handed to the runtime, pinned by digest. */
export function imageRef(language) {
  const l = LANGUAGES[language];
  if (!l) throw new Error(`unknown language "${language}"`);
  return `${l.repo}@${l.digest}`;
}

/** The human readable form, tag and digest. */
export function imageLabel(language) {
  const l = LANGUAGES[language];
  return `${l.repo}:${l.tag}@${l.digest}`;
}

/** Guess the language from a file name, or null. */
export function languageFromFile(file) {
  const lower = String(file).toLowerCase();
  for (const [name, l] of Object.entries(LANGUAGES)) {
    if (l.extensions.some((e) => lower.endsWith(e))) return name;
  }
  return null;
}
