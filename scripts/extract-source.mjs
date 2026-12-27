import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entryPoint = path.join(root, 'src', 'main.tsx');

if (fs.existsSync(entryPoint)) {
  console.log('[extract-source] Source files are already present.');
  process.exit(0);
}

const zipName = fs
  .readdirSync(root)
  .find((name) => name.toLowerCase().endsWith('.zip'));

if (!zipName) {
  throw new Error('No source ZIP was found in the project root.');
}

const zipPath = path.join(root, zipName);
const archive = fs.readFileSync(zipPath);
const endOfCentralDirectorySignature = 0x06054b50;
let endOfCentralDirectory = -1;

// The EOCD record is at the end of the archive, after an optional comment.
for (let i = archive.length - 22; i >= Math.max(0, archive.length - 65557); i--) {
  if (archive.readUInt32LE(i) === endOfCentralDirectorySignature) {
    endOfCentralDirectory = i;
    break;
  }
}

if (endOfCentralDirectory === -1) {
  throw new Error(`Could not read the source archive: ${zipName}`);
}

const entryCount = archive.readUInt16LE(endOfCentralDirectory + 10);
let offset = archive.readUInt32LE(endOfCentralDirectory + 16);
let extractedFiles = 0;

for (let entryIndex = 0; entryIndex < entryCount; entryIndex++) {
  if (archive.readUInt32LE(offset) !== 0x02014b50) {
    throw new Error(`Invalid ZIP directory entry at byte ${offset}.`);
  }

  const compression = archive.readUInt16LE(offset + 10);
  const compressedSize = archive.readUInt32LE(offset + 20);
  const uncompressedSize = archive.readUInt32LE(offset + 24);
  const nameLength = archive.readUInt16LE(offset + 28);
  const extraLength = archive.readUInt16LE(offset + 30);
  const commentLength = archive.readUInt16LE(offset + 32);
  const localHeaderOffset = archive.readUInt32LE(offset + 42);
  const name = archive
    .subarray(offset + 46, offset + 46 + nameLength)
    .toString('utf8')
    .replaceAll('\\', '/');

  const segments = name.split('/').filter((segment) => segment && segment !== '.');
  const isDirectory = name.endsWith('/');
  const isUnsafe =
    name.startsWith('/') ||
    /^[a-zA-Z]:/.test(name) ||
    segments.some((segment) => segment === '..');

  if (isUnsafe) {
    throw new Error(`Refusing to extract unsafe ZIP path: ${name}`);
  }

  // The repository already holds the root configuration. Only restore the
  // missing application source tree from the uploaded source bundle.
  if (segments[0] === 'src') {
    const target = path.resolve(root, ...segments);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`Refusing to write outside the project: ${name}`);
    }

    if (isDirectory) {
      fs.mkdirSync(target, {recursive: true});
    } else {
      if (archive.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Invalid ZIP file header for ${name}.`);
      }

      const localNameLength = archive.readUInt16LE(localHeaderOffset + 26);
      const localExtraLength = archive.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
      const compressed = archive.subarray(dataStart, dataStart + compressedSize);
      let contents;

      if (compression === 0) {
        contents = compressed;
      } else if (compression === 8) {
        contents = zlib.inflateRawSync(compressed);
        if (contents.length !== uncompressedSize) {
          throw new Error(`Unexpected uncompressed size for ${name}.`);
        }
      } else {
        throw new Error(`Unsupported ZIP compression method ${compression} for ${name}.`);
      }

      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, contents);
      extractedFiles++;
    }
  }

  offset += 46 + nameLength + extraLength + commentLength;
}

if (!fs.existsSync(entryPoint)) {
  throw new Error('The source bundle did not contain src/main.tsx.');
}

console.log(`[extract-source] Restored ${extractedFiles} source files from ${zipName}.`);
