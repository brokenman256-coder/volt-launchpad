import { memeAvatarDataUrl } from "./meme-art";

/** Back-compat helper used across the app */
export function coinAvatarUrl(seed: string, symbol: string): string {
  return memeAvatarDataUrl(seed, symbol);
}
