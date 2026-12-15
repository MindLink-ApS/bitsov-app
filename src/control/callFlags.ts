/**
 * Call media path for this build (M6 line A1).
 *
 * Owner decision (M6): the node is the cell. Call audio goes app -> own node
 * -> peer node -> peer app over the node's owner-scoped media socket, which
 * the Rust host owns. Direct app-to-app WebRTC media is OFF in M6 builds and
 * is never the call path; its code stays in the tree, unreachable while this
 * flag says `node`.
 *
 * The value is fixed at build time by vite.config.ts from `VITE_CALL_MEDIA`
 * (shared with the parent build process, like `VITE_STARTER_BALANCE`). Only
 * the exact value `webrtc` selects the pre-M6 lab path; everything else,
 * including an unset variable, is the M6 profile.
 */
export type CallMediaPath = 'node' | 'webrtc';

export type CallMediaEnv = { VITE_CALL_MEDIA?: string; VITE_CALL_VIDEO?: string; VITE_CALL_SEAL?: string };

/**
 * This build's values, each read as its own constant so the build's `define`
 * (vite.config.ts) decides it. Reading the whole `import.meta.env` object would
 * also pick up a Vite `.env` file, which the parent build process and the Rust
 * host never see.
 */
const buildCallEnv = (): CallMediaEnv => ({
  VITE_CALL_MEDIA: import.meta.env.VITE_CALL_MEDIA,
  VITE_CALL_VIDEO: import.meta.env.VITE_CALL_VIDEO,
  VITE_CALL_SEAL: import.meta.env.VITE_CALL_SEAL,
});

export function callMediaPath(env: CallMediaEnv = buildCallEnv()): CallMediaPath {
  return env.VITE_CALL_MEDIA === 'webrtc' ? 'webrtc' : 'node';
}

/** Node-routed audio is the call path; app-to-app media, video and meetings are off. */
export const nodeRoutedAudio = (env?: CallMediaEnv) => callMediaPath(env) === 'node';

/**
 * Node-routed video, off by default: only the exact value `node` turns it on,
 * and only on the node-routed path. With it off, a call is audio as above and
 * a video offer is answered as audio. It goes the same way as the audio and
 * both nodes can read it; the call card says so. A build with sealing on
 * has no video: video is never sealed, and a sealed call sends nothing in the
 * clear.
 */
export const nodeRoutedVideo = (env: CallMediaEnv = buildCallEnv()) =>
  callMediaPath(env) === 'node' && env.VITE_CALL_VIDEO === 'node' && env.VITE_CALL_SEAL !== 'sealed';

/**
 * App-to-app sealing of node-routed audio, off by default: only the exact
 * value `sealed` turns it on, and only on the node-routed path. With it off
 * a call sends the same bytes as a build without the code.
 */
export const sealedAudio = (env: CallMediaEnv = buildCallEnv()) =>
  callMediaPath(env) === 'node' && env.VITE_CALL_SEAL === 'sealed';
