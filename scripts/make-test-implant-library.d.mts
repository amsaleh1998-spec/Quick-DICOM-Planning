/** A small made-up implant library for the tests, as a .qdplib file (bytes). `format: 1`: as before abutments; 2: before sleeves. */
export function makeTestImplantLibrary(opts?: { library?: number; format?: 1 | 2 | 3 }): Uint8Array;

/** The test library's guide sleeves (Testco / Taper TX). */
export const TEST_SLEEVES: { name: string; inner: number; outer: number; height: number; offsets: number[]; sizes: string[] | null; shape: boolean }[];

/** The test library's anchor pins (Testco), with their sleeves. */
export const TEST_PINS: { name: string; diameter: number; length: number; sleeve: { name: string; inner: number; outer: number; height: number; offsets: number[] } }[];

/** A made-up sleeve shape in its own frame (axis z, bottom at z = 0), with a collar on top. */
export function sleeveMesh(inner: number, outer: number, height: number): { pos: number[][]; idx: number[][] };

/** The test library's abutments (Testco / Taper TX). */
export const TEST_ABUTMENTS: { name: string; gh: number; angle: number; sizes: string[] | null }[];

/** A made-up abutment mesh (seated at z = 0) with its exact prosthetic axis and height. */
export function abutmentMesh(
  gh: number,
  angle: number,
): { pos: number[][]; idx: number[][]; axis: { p: number[]; d: number[] }; top: number };

/** A made-up threaded implant mesh (platform at z = 0, apex at z = -L), with an optional collar above. */
export function implantMesh(d: number, L: number, collar?: { h: number; flare: number }): { pos: number[][]; idx: number[][] };
