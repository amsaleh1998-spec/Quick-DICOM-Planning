// ZIP archives: what is written is read back, whole or entry by entry, also in the form used past 4 GB.
import { describe, expect, it } from 'vitest';
import { readZip, readZipFile, writeZip, zipEntriesAsFiles } from '../../src/zip';

const noise = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (Math.imul(i + seed, 2654435761) >>> 13) & 255);
const entries = [
  { name: 'project.json', data: new TextEncoder().encode('{"a":1}') },
  { name: 'volume.raw', data: new Uint8Array(5000).fill(7) }, // (gets smaller)
  { name: 'followups/3.raw', data: noise(4000, 3) }, // (does not)
  { name: 'empty', data: new Uint8Array(0) },
];

describe('ZIP archives', () => {
  for (const [what, farFrom] of [['usual', undefined], ['ZIP64', 1000]] as const)
    it(`reads back what it wrote (${what})`, async () => {
      const zip = await writeZip(entries, undefined, farFrom);
      const bytes = new Uint8Array(await zip.arrayBuffer());
      // the ZIP64 end record is there only when needed
      const has64 = bytes.some((_, i) => bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 6 && bytes[i + 3] === 6);
      expect(has64).toBe(what === 'ZIP64');
      const all = await readZipFile(zip);
      expect([...all.keys()]).toEqual(entries.map((e) => e.name));
      for (const e of entries) expect(Buffer.from(all.get(e.name)!).equals(Buffer.from(e.data))).toBe(true);
      const files = await zipEntriesAsFiles(zip);
      expect(files.map((f) => [f.name, f.size])).toEqual([['project.json', 7], ['volume.raw', 5000], ['3.raw', 4000], ['empty', 0]]);
      if (what === 'usual') expect((await readZip(await zip.arrayBuffer())).get('volume.raw')!.length).toBe(5000);
    });

  it('packs entries as they are made', async () => {
    async function* made() {
      yield* entries;
    }
    const seen: number[] = [];
    const all = await readZipFile(await writeZip(made(), (f) => seen.push(f), undefined, entries.length));
    expect([...all.keys()]).toEqual(entries.map((e) => e.name));
    expect(seen).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it('says so when a file is no archive', async () => {
    await expect(readZipFile(new Blob([noise(500, 1)]))).rejects.toThrow('Not a ZIP');
  });
});
