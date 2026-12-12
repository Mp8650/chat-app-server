import mongoose from 'mongoose';

export function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
export function validateId(id) {
  requireValue(typeof id === 'string' && mongoose.isObjectIdOrHexString(id), 'Invalid ID');
  return id;
}
export function validateImage(image) {
  const maxBytes = 10 * 1024 * 1024;
  requireValue(typeof image === 'string' && image.length <= Math.ceil(maxBytes / 3) * 4 + 128, 'Choose an image up to 10 MB', 413);
  requireValue(typeof image === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image), 'Choose a PNG, JPEG, WebP or GIF image');
  const encoded = image.slice(image.indexOf(',') + 1);
  requireValue(encoded.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded), 'This image is not encoded correctly');
  requireValue(Buffer.byteLength(encoded, 'base64') <= maxBytes, 'Choose an image up to 10 MB', 413);
}
