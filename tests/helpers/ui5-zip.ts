/** Minimal ZIP writer and reader for the UI5 deployment tests (stored and deflated entries). */
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export type ZipFiles = Record<string, Buffer | string>;

export interface ZipOptions {
  stored?: boolean;
  flags?: number;
  /** Unix mode by path, for the central directory. */
  modes?: Record<string, number>;
  /** Uncompressed size to declare by path, instead of the real one. */
  declared?: Record<string, number>;
  /** Four stray bytes before this file; the number of files means before the directory. */
  gapBefore?: number;
  /** Sizes and checksum repeated after each file, with or without a signature. */
  descriptors?: 'signed' | 'plain' | 'wrong';
  /** Written again at the end, under the same name. */
  twice?: string;
}

export function buildZip(files: ZipFiles, options: ZipOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  const list = Object.entries(files);
  if (options.twice) list.push([options.twice, files[options.twice]!]);
  const stray = (index: number) => {
    if (options.gapBefore !== index) return;
    locals.push(Buffer.from('gap!'));
    offset += 4;
  };
  for (const [index, [path, value]] of list.entries()) {
    stray(index);
    const name = Buffer.from(path, 'utf8');
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const packed = options.stored ? data : deflateRawSync(data);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE((options.flags ?? 0x0800) | (options.descriptors ? 8 : 0), 2);
    common.writeUInt16LE(options.stored ? 0 : 8, 4);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(options.declared?.[path] ?? data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const after = options.descriptors
      ? [
          ...(options.descriptors === 'plain' ? [] : [Buffer.from('504b0708', 'hex')]),
          options.descriptors === 'wrong' ? Buffer.alloc(12, 1) : common.subarray(10, 22),
        ]
      : [];
    const local = Buffer.concat([Buffer.from('504b0304', 'hex'), common, name, packed, ...after]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(((options.modes?.[path] ?? 0) << 16) >>> 0, 6);
    tail.writeUInt32LE(offset, 10);
    // Central header: signature, made-by, the 26 shared bytes, comment/disk/attributes, local offset.
    directory.push(Buffer.concat([Buffer.from('504b0102', 'hex'), Buffer.from([20, 0]), common, tail, name]));
    locals.push(local);
    offset += local.length;
  }
  stray(list.length);
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

export function readZip(zip: Buffer): Map<string, Buffer> {
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < zip.readUInt16LE(end + 10); index += 1) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
    if (!name.endsWith('/'))
      files.set(name, zip.readUInt16LE(at + 10) === 0 ? Buffer.from(data) : inflateRawSync(data));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

export const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
