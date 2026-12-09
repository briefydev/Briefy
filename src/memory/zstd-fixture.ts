// zlib with every tape compressed and decompressed in this process counted — what a test mocks it with
// (`vi.mock(import('node:zlib'), …)`): a thread loads its own zlib, so what is counted ran on the daemon's loop. A module
// of its own that loads nothing at run time: a mock of zlib that loaded the store would wait on itself.
import type * as Zlib from 'node:zlib';

export const zstdCounted = async (load: () => Promise<typeof Zlib>, counted: { compressed: number; decompressed: number }): Promise<typeof Zlib> => {
  const real = await load();
  const zstdCompressSync: typeof real.zstdCompressSync = (buffer, options) => {
    counted.compressed += 1;
    return real.zstdCompressSync(buffer, options);
  };
  const zstdDecompressSync: typeof real.zstdDecompressSync = (buffer, options) => {
    counted.decompressed += 1;
    return real.zstdDecompressSync(buffer, options);
  };
  return { ...real, zstdCompressSync, zstdDecompressSync };
};
