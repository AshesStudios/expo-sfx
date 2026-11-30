/** What native play() returns. Must match the native modules. */
export const PlayStatus = {
  STARTED: 0,
  /** Silenced on purpose (Android ringer mode). Counts as played. */
  SILENCED: 1,
  NOT_LOADED: 2,
  FAILED: 3,
  /** The platform does not play sounds; already reported once by the native side. */
  UNSUPPORTED: 4,
} as const;
