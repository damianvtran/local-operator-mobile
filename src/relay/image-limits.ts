/** v1 image uploads use the entire tunnel body budget for non-final
 * chunks. A larger JSON request cannot cross that same gateway. */
export const IMAGE_CHUNK_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 32 * 1024 * 1024;

/** Retain the existing metadata budget in addition to a full-resolution
 * photo budget in base64. Sealed storage remains bounded and can cover
 * e.g. two 6,783,677-byte camera photos (18,089,808 base64 characters). */
export const PHOTO_RECORD_CHARS =
	4 * Math.ceil(MAX_PHOTO_BYTES / 3) + 4 * 1024 * 1024;
