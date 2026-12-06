// Isolated image decoding bounds CPU/memory and keeps derived bytes away from the original.
import fs from 'node:fs/promises';
import Jimp from 'jimp';
import { imageDimensions, OCR_LIMITS } from '../../src/ocr.js';

const [input, output, serialized] = process.argv.slice(2);
if (!input || !output || input === output) throw new Error('Distinct image input and derived output are required');
const options = JSON.parse(serialized || '{}');
const st = await fs.stat(input);
if (!st.isFile() || st.size > OCR_LIMITS.imageBytes) throw new Error('OCR image exceeds byte limit');
const bytes = await fs.readFile(input);
const dimensions = imageDimensions(bytes);
const image = await Jimp.read(bytes);
if (image.bitmap.width !== dimensions.width || image.bitmap.height !== dimensions.height) throw new Error('Decoded image dimensions do not match the header');
const region = options.region;
if (region) {
    if (region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1 || region.x + region.width > dimensions.width || region.y + region.height > dimensions.height) throw new Error('OCR crop region is outside the image');
    image.crop(region.x, region.y, region.width, region.height);
}
if (options.rotation) image.rotate(-options.rotation); // Jimp's positive angle is counter-clockwise.
const png = await image.getBufferAsync(Jimp.MIME_PNG);
if (png.length > OCR_LIMITS.imageBytes) throw new Error('Prepared OCR image exceeds byte limit');
await fs.writeFile(output, png, { flag: 'wx' });
process.stdout.write(JSON.stringify({ sourceWidth: dimensions.width, sourceHeight: dimensions.height, width: image.bitmap.width, height: image.bitmap.height, wordCoordinates: 'prepared image pixels after crop and clockwise rotation' }));
