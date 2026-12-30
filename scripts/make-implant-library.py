#!/usr/bin/env python3
"""
Build an implant library file from implant STL files - open-source or generic implant models you
may use (none is included with Quick DICOM Planning) - laid out as

    <root>/<Range>/Implants/<System>/<[prefix ]diameter x length mm>.stl
    <root>/<Range>/Abutments/<System>/[<prefix>/]<name>.stl          (optional)
    <root>/<Range>/Sleeves/<System>/[<prefix>/]<name>.json           (optional, + <name>.stl)
    <root>/<Range>/Pins/<name>.json                                    (optional)

in the usual CAD library frame: the implant axis along z, the coronal end up (+z), the apex at
negative z and the origin at the implant's reference level (platform / shoulder). Abutments are in
that same frame, seated in the connection; they fit every size of their system, or - in a folder
named after a platform prefix (NC, RC ...) - the sizes with that prefix. An abutment's name may give
its angulation ("17°", "17 deg") and gingival height ("GH 2").

Guide sleeves (the metal inserts of a surgical guide) are described by a JSON file each:
    {"inner": 5.0, "outer": 5.8, "height": 5, "offsets": [4, 6]}
- bore and outer diameter, height (mm), and the platform distances they allow (mm, from the implant
platform along its axis to the sleeve's bottom). A sleeve may have its shape beside it (<name>.stl,
in its own frame: axis along z, bottom at z = 0). Like abutments, they fit every size of their
system, or - in a folder named after a platform prefix - the sizes with that prefix.

Anchor (fixation) pins of a range, with the sleeve that guides them, are one JSON file each:
    {"diameter": 1.5, "length": 15, "sleeve": {"name": "Pin sleeve", "inner": 1.55, "outer": 3, "height": 5, "offsets": [2, 3, 4]}}
(the sleeve's distances measured from where the pin enters the bone). They are listed in index.json.

The app has a library creator too (Implants panel -> Implant library -> Library creator), which
builds the same file in the browser; both write the format described in src/libraryFormat.ts.

    pip install numpy pyfqmr     (pyfqmr only for meshes above MAX_TRIS triangles)
    python3 scripts/make-implant-library.py "<root>" quick-dicom-implant-library-vN.qdplib \
        [--library-version N] [--previous quick-dicom-implant-library-vM.qdplib]

The .qdplib file is imported in the app (Implants panel -> Implant library). Library files are never
put in the repository or on the website (.gitignore keeps *.qdplib out). Quick DICOM Planning is for
demonstration and educational purposes only.

Library version: every build is a new version of the library (`library` in index.json). Importing
a newer version replaces the older one in the app. Without --library-version the version is one
more than the one in --previous (or in the output file, if it exists), else 1.

What it writes: one library file (a ZIP, format version 3) with
  - index.json: format, the library version, then ranges ("brands" in the file format) -> systems (file, size in bytes) -> sizes, with the nominal diameter / length from the file name
    and what was measured on the mesh: the platform level (`zp`, the origin or the top of the mesh
    when that lies below it), the length from the platform to the apex (`len`), the widest
    diameter of the part in bone (`dia`), the diameter near the apex (`apex`), the height of the
    connection above the platform (`top`, where an abutment sits: tissue-level collars, ball heads);
    and, per system, its abutments: name, the sizes they fit (null = all), angulation and gingival
    height when known, their height (`top`) and prosthetic axis (`axis`: where the screw channel
    opens, `p`, and its direction, `d` - from the top face of the mesh, as the app computes it);
    and its sleeves: name, the sizes they fit, inner / outer diameter, height, platform distances
    (`offsets`) and whether a shape is stored (`shape`);
  - systems/<name>.qdpi, one per system: a binary (header JSON + per size and per abutment int16
    positions in 1/500 mm and uint16 triangle indices), deflate-compressed (zlib). Meshes are
    decimated to at most MAX_TRIS triangles (fine enough to show the threads).
"""
import json
import os
import re
import struct
import sys
import zipfile
import zlib

import numpy as np

FORMAT_VERSION = 3
QUANT = 500.0  # positions in 1/500 mm (int16: +-65 mm)
MAX_TRIS = 5000
NAME = re.compile(r'^(?:(.*?)\s+)?(\d+(?:[.,]\d+)?)\s*[x\u00d7]\s*(\d+(?:[.,]\d+)?)\s*mm\.stl$', re.I)


def load_stl(path):
    b = open(path, 'rb').read()
    if b[:5].lower() == b'solid' and b'facet' in b[:400]:
        v = [list(map(float, l.split()[1:4])) for l in b.decode('latin1').splitlines() if l.strip().startswith('vertex')]
        tri = np.array(v, dtype=np.float64).reshape(-1, 3, 3)
    else:
        n = struct.unpack('<I', b[80:84])[0]
        rec = np.frombuffer(b[84:84 + n * 50], dtype=np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('a', '<u2')]))
        tri = rec['v'].astype(np.float64)
    # weld identical vertices
    flat = tri.reshape(-1, 3)
    key = np.round(flat * 1e4).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    pos = flat[first]
    idx = inv.reshape(-1, 3)
    idx = idx[(idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])]
    return pos, idx


def decimate(pos, idx):
    if len(idx) <= MAX_TRIS:
        return pos, idx
    import pyfqmr  # (only needed for large meshes)
    s = pyfqmr.Simplify()
    s.setMesh(pos, idx)
    s.simplify_mesh(target_count=MAX_TRIS, aggressiveness=5, preserve_border=True, verbose=0)
    p, f, _ = s.getMesh()
    return np.asarray(p, dtype=np.float64), np.asarray(f, dtype=np.int64)


def clean(name):
    name = re.sub(r'#U([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), name)
    return name.replace(' _ ', ' / ')


def measure(pos, L):
    z = pos[:, 2]
    r = np.hypot(pos[:, 0], pos[:, 1])
    zmin, zmax = float(z.min()), float(z.max())
    zp = min(0.0, zmax)  # platform level
    # some libraries put the origin inside the implant: the whole mesh is the nominal length, so
    # the platform is its top
    if abs((zmax - zmin) - L) < 0.3 and abs(-zmin - L) > 0.5:
        zp = zmax
    length = zp - zmin
    bone = z <= zp + 1e-6
    dia = 2 * float(r[bone].max()) if bone.any() else 2 * float(r.max())
    near_apex = z <= zmin + min(1.5, length * 0.2)
    apex = 2 * float(r[near_apex].max())
    # the cone from the widest diameter at the platform to `apex` must enclose the whole part in
    # bone (the app draws it where the implant is covered, and measures nerve distances to it)
    r0 = dia / 2
    t = (zp - z[bone]) / max(length, 1e-6)
    ok = t > 0.02
    if ok.any():
        need = ((r[bone][ok] - r0 * (1 - t[ok])) / t[ok]).max()
        apex = max(apex, 2 * float(need))
    return {'zp': round(zp, 3), 'len': round(length, 3), 'dia': round(dia, 3), 'apex': round(min(apex, dia), 3), 'top': round(zmax - zp, 3)}


def abutment_axis(pos, idx):
    """The prosthetic axis of an abutment mesh, as the app derives it (src/libraryFormat.ts): its top
    face - the largest group of triangles facing up (n.z > 0.3), with the whole mesh below their
    plane (within 0.02 mm), whose normals agree within 5 degrees - gives the direction (their
    area-weighted normal) and the start (their area-weighted centre)."""
    a, b, c = pos[idx[:, 0]], pos[idx[:, 1]], pos[idx[:, 2]]
    n = np.cross(b - a, c - a)
    ln = np.linalg.norm(n, axis=1)
    ok = ln > 1e-12
    nz = np.zeros_like(ln)
    nz[ok] = n[ok, 2] / ln[ok]
    cand = np.where(ok & (nz > 0.3))[0]
    cn = n[cand] / ln[cand, None]
    plane = np.einsum('ij,ij->i', cn, a[cand])
    reach = (cn @ pos.T).max(axis=1)
    keep = reach - plane <= 0.02
    cand, cn = cand[keep], cn[keep]
    if not len(cand):
        top = pos[pos[:, 2] > pos[:, 2].max() - 0.2]
        return {'p': [round(float(top[:, 0].mean()), 3), round(float(top[:, 1].mean()), 3), round(float(pos[:, 2].max()), 3)], 'd': [0.0, 0.0, 1.0]}
    area = ln[cand] / 2
    agree = (cn @ cn.T) > np.cos(np.radians(5))
    best = int(np.argmax(agree.astype(float) @ area))
    g = agree[best]
    d = (cn[g] * area[g, None]).sum(axis=0)
    cen = ((a[cand] + b[cand] + c[cand]) / 3)[g]
    p = (cen * area[g, None]).sum(axis=0) / area[g].sum()
    d = d / np.linalg.norm(d)
    return {'p': [round(float(v), 3) for v in p], 'd': [round(float(v), 3) for v in d]}


def abutment_name(name):
    a = re.search(r'(\d+(?:[.,]\d+)?)\s*(?:\u00b0|deg)', name, re.I)
    g = re.search(r'\bGH\s*(\d+(?:[.,]\d+)?)', name, re.I)
    return (float(a.group(1).replace(',', '.')) if a else None, float(g.group(1).replace(',', '.')) if g else None)


def read_abutments(root, brand, system, sizes):
    """The abutments of a system: <Range>/Abutments/<System>/[<prefix>/]<name>.stl, moved into the
    platform frame of the system's first size they fit (its zp)."""
    adir = os.path.join(root, brand, 'Abutments', system)
    if not os.path.isdir(adir):
        return []
    found = []
    for entry in sorted(os.listdir(adir), key=str.lower):
        path = os.path.join(adir, entry)
        if os.path.isdir(path):
            fits = [s['label'] for s in sizes if s['prefix'] == clean(entry)]
            found += [(os.path.join(path, f), fits) for f in sorted(os.listdir(path), key=str.lower) if f.lower().endswith('.stl')]
        elif entry.lower().endswith('.stl'):
            found.append((path, None))
    out = []
    for path, fits in found:
        if fits == []:
            continue
        pos, idx = decimate(*load_stl(path))
        ref = next(s for s in sizes if fits is None or s['label'] in fits)
        pos = pos - np.array([0.0, 0.0, ref['zp']])
        name = clean(os.path.splitext(os.path.basename(path))[0])
        axis = abutment_axis(pos, idx)
        angle, gingiva = abutment_name(name)
        if angle is None:
            d = np.array(axis['d'])
            angle = round(float(np.degrees(np.arccos(np.clip(d[2] / np.linalg.norm(d), -1, 1)))), 1)
        out.append(({'name': name, 'sizes': fits, 'angle': angle, 'gingiva': gingiva, 'top': round(float(pos[:, 2].max()), 3), 'axis': axis}, pos, idx))
    return out


def read_sleeves(root, brand, system, sizes):
    """The guide sleeves of a system: <Range>/Sleeves/<System>/[<prefix>/]<name>.json, each with its
    shape (<name>.stl beside it, in its own frame) when there is one."""
    sdir = os.path.join(root, brand, 'Sleeves', system)
    if not os.path.isdir(sdir):
        return []
    found = []
    for entry in sorted(os.listdir(sdir), key=str.lower):
        path = os.path.join(sdir, entry)
        if os.path.isdir(path):
            fits = [s['label'] for s in sizes if s['prefix'] == clean(entry)]
            found += [(os.path.join(path, f), fits) for f in sorted(os.listdir(path), key=str.lower) if f.lower().endswith('.json')]
        elif entry.lower().endswith('.json'):
            found.append((path, None))
    out = []
    for path, fits in found:
        if fits == []:
            continue
        spec = json.load(open(path, encoding='utf-8'))
        name = clean(os.path.splitext(os.path.basename(path))[0])
        entry = {'name': name, 'sizes': fits, 'inner': float(spec['inner']), 'outer': float(spec['outer']), 'height': float(spec['height']),
                 'offsets': sorted(float(o) for o in spec.get('offsets', [])), 'shape': False}
        shape = os.path.splitext(path)[0] + '.stl'
        mesh = decimate(*load_stl(shape)) if os.path.exists(shape) else None
        entry['shape'] = mesh is not None
        out.append((entry, mesh))
    return out


def read_pins(root, brand):
    """The anchor pins of a range: <Range>/Pins/<name>.json."""
    pdir = os.path.join(root, brand, 'Pins')
    if not os.path.isdir(pdir):
        return []
    out = []
    for f in sorted(os.listdir(pdir), key=str.lower):
        if not f.lower().endswith('.json'):
            continue
        spec = json.load(open(os.path.join(pdir, f), encoding='utf-8'))
        sl = spec['sleeve']
        out.append({'name': clean(os.path.splitext(f)[0]), 'diameter': float(spec['diameter']), 'length': float(spec['length']),
                    'sleeve': {'name': sl.get('name', 'Sleeve'), 'inner': float(sl['inner']), 'outer': float(sl['outer']), 'height': float(sl['height']),
                               'offsets': sorted(float(o) for o in sl.get('offsets', []))}})
    return out


def pack(pos, idx):
    q = np.clip(np.round(pos * QUANT), -32768, 32767).astype(np.int16)
    return q.tobytes() + idx.astype(np.uint16).tobytes()


def library_version(out, args):
    if '--library-version' in args:
        return int(args[args.index('--library-version') + 1])
    previous = args[args.index('--previous') + 1] if '--previous' in args else out
    try:
        with zipfile.ZipFile(previous) as z:
            return json.loads(z.read('index.json')).get('library', 0) + 1
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return 1


def main():
    root, out = sys.argv[1], sys.argv[2]
    if not out.endswith('.qdplib'):
        sys.exit('The output is a library file: …/quick-dicom-implant-library-vN.qdplib')
    library = library_version(out, sys.argv[3:])
    print(f'Library version {library}', flush=True)
    index = {'format': 'qdp-implant-library', 'version': FORMAT_VERSION, 'library': library, 'quant': QUANT, 'brands': []}
    files = {}
    for brand in sorted(os.listdir(root), key=str.lower):
        bdir = os.path.join(root, brand, 'Implants')
        pins = read_pins(root, brand)
        if not os.path.isdir(bdir) and not pins:
            continue
        systems = []
        for system in sorted(os.listdir(bdir), key=str.lower) if os.path.isdir(bdir) else []:
            sdir = os.path.join(bdir, system)
            found = []
            for f in os.listdir(sdir):
                m = NAME.match(f)
                if m:
                    found.append((m.group(1) or '', float(m.group(2).replace(',', '.')), float(m.group(3).replace(',', '.')), f))
            if not found:
                continue
            found.sort(key=lambda x: (x[0], x[1], x[2]))
            sizes, blobs, off = [], [], 0
            for prefix, d, L, f in found:
                pos, idx = decimate(*load_stl(os.path.join(sdir, f)))
                info = measure(pos, L)
                blob = pack(pos, idx)
                label = f'{prefix + " " if prefix else ""}{d:g} × {L:g} mm'
                sizes.append({'label': label, 'prefix': prefix, 'd': d, 'L': L, **info, 'nv': len(pos), 'nt': len(idx), 'offset': off})
                blobs.append(blob)
                off += len(blob)
            abutments = []
            for entry, pos, idx in read_abutments(root, brand, system, sizes):
                blob = pack(pos, idx)
                abutments.append({**entry, 'nv': len(pos), 'nt': len(idx), 'offset': off})
                blobs.append(blob)
                off += len(blob)
            sleeves = []
            for entry, mesh in read_sleeves(root, brand, system, sizes):
                if mesh is not None:
                    pos, idx = mesh
                    blob = pack(pos, idx)
                    sleeves.append({**entry, 'nv': len(pos), 'nt': len(idx), 'offset': off})
                    blobs.append(blob)
                    off += len(blob)
                else:
                    sleeves.append(entry)
            slug = re.sub(r'[^a-z0-9]+', '-', f'{brand}-{system}'.lower().replace('+', ' plus')).strip('-')
            head = {'format': 'QDPI', 'brand': clean(brand), 'system': clean(system), 'quant': QUANT, 'sizes': sizes}
            if abutments:
                head['abutments'] = abutments
            if sleeves:
                head['sleeves'] = sleeves
            header = json.dumps(head).encode()
            data = zlib.compress(b'QDPI' + struct.pack('<II', 3 if sleeves else 2 if abutments else 1, len(header)) + header + b''.join(blobs), 9)
            name = f'systems/{slug}.qdpi'
            files[name] = data
            entry = {'name': clean(system), 'file': name, 'bytes': len(data), 'sizes': [{k: s[k] for k in ('label', 'prefix', 'd', 'L', 'zp', 'len', 'dia', 'apex', 'top')} for s in sizes]}
            if abutments:
                entry['abutments'] = [{k: a[k] for k in ('name', 'sizes', 'angle', 'gingiva', 'top', 'axis')} for a in abutments]
            if sleeves:
                entry['sleeves'] = [{k: v[k] for k in ('name', 'sizes', 'inner', 'outer', 'height', 'offsets', 'shape')} for v in sleeves]
            systems.append(entry)
            print(f'{brand} / {system}: {len(sizes)} sizes, {len(abutments)} abutments, {len(sleeves)} sleeves, {len(data) / 1e6:.2f} MB', flush=True)
        if systems or pins:
            index['brands'].append({'name': clean(brand), 'systems': systems, **({'pins': pins} if pins else {})})
            if pins:
                print(f'{brand}: {len(pins)} anchor pins', flush=True)
    with zipfile.ZipFile(out, 'w') as z:
        z.writestr('index.json', json.dumps(index, separators=(',', ':')), compress_type=zipfile.ZIP_DEFLATED)
        for name, data in files.items():
            z.writestr(name, data, compress_type=zipfile.ZIP_STORED)  # already compressed
    print(f'Wrote {out}: library version {library}, {len(files)} systems, {os.path.getsize(out) / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
