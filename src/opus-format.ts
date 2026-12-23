export const SOURCE_FRAME = 441; // 20 ms at 22050 Hz
export const OPUS_RATE = 24000;
export const OPUS_FRAME = 480;
export const PRE_SKIP = 156; // 6.5 ms of encoder delay
export const SHARD_FRAMES = 196608;
export const BLOCK = 12;
export const PREROLL = 4;

// KVO1: one pair of absolute byte offsets [start, end) per decode block,
// including preroll and lookahead, followed by uint16LE-prefixed Opus packets.
export const MAGIC = "KVO1";
export const HEADER_BYTES = 4 + SHARD_FRAMES / BLOCK * 8;
