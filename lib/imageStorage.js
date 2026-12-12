import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import cloudinary from './cloudinary.js';
import { requireValue, validateImage } from './http.js';

export const uploadDirectory = () => path.resolve(process.env.LOCAL_UPLOAD_DIR || fileURLToPath(new URL('../uploads/', import.meta.url)));
const extensions = { png: 'png', jpeg: 'jpg', webp: 'webp', gif: 'gif' };

export const imageStorage = {
  async upload(image) {
    validateImage(image);
    const provider = process.env.IMAGE_STORAGE || 'local';
    requireValue(['local', 'cloudinary'].includes(provider), 'Image storage is not configured', 503);
    if (provider === 'cloudinary') return cloudinary.uploader.upload(image, { resource_type: 'image' });
    const type = image.slice(11, image.indexOf(';'));
    const bytes = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
    const valid = type === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : type === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : type === 'gif' ? ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    requireValue(valid, 'The file does not match its image type');
    const filename = `${randomBytes(16).toString('hex')}.${extensions[type]}`;
    await mkdir(uploadDirectory(), { recursive: true });
    await writeFile(path.join(uploadDirectory(), filename), bytes, { flag: 'wx' });
    return { secure_url: `/uploads/${filename}`, public_id: `local:${filename}` };
  },
  async destroy(publicId) {
    if (!publicId.startsWith('local:')) return cloudinary.uploader.destroy(publicId, { invalidate: true });
    requireValue(/^local:[a-f0-9]{32}\.(png|jpg|webp|gif)$/.test(publicId), 'Invalid stored image ID');
    try { await unlink(path.join(uploadDirectory(), publicId.slice(6))); return { result: 'ok' }; }
    catch (error) { if (error.code === 'ENOENT') return { result: 'not found' }; throw error; }
  },
};
