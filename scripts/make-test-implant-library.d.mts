/** A small made-up implant library for the tests, as a .qdplib file (bytes). `format: 1`: as before abutments. */
export function makeTestImplantLibrary(opts?: { library?: number; format?: 1 | 2 }): Uint8Array;

/** The test library's abutments (Testco / Taper TX). */
export const TEST_ABUTMENTS: { name: string; gh: number; angle: number; sizes: string[] | null }[];

/** A made-up abutment mesh (seated at z = 0) with its exact prosthetic axis and height. */
export function abutmentMesh(
  gh: number,
  angle: number,
): { pos: number[][]; idx: number[][]; axis: { p: number[]; d: number[] }; top: number };
