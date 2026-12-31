# Quick DICOM Planning

A lightweight, browser-only viewer for quick dental implant planning on CBCT scans.
Everything runs locally in the browser – no data is uploaded anywhere.

> **For demonstration and educational purposes only.** Quick DICOM Planning is not a medical device and must not be
> used for diagnosis, treatment planning or any other clinical purpose. It works with **open-source or generic
> libraries only** – generic implants (or implant models from an open-source or generic library file you import),
> open-source tooth shapes (BodyParts3D) and the openly published DentalSegmentator and TotalSegmentator models. No manufacturer implant library
> is included or provided. The app shows the same notice on its start screen, in its status bar, in the help and in
> the planning report.

## Interface

- **Start screen**: drop a CBCT (files, folder, ZIP or project), use the buttons, or reopen a scan from **Recent**
  (Chrome / Edge remember the files you opened through *Open*; reopening may ask for read access again). Until a scan
  is open, what cannot work yet is not offered: Save, Export, the ruler and the Reorient tools are disabled, window /
  level and the Objects list are not shown, and the status bar says how to start.
- **Several patients in one folder**: when the files hold scans of more than one patient (told apart by ID, name and
  birth date), a dialog shows each one – name, ID, birth date, sex, scan date, the scans with their number of images
  and a picture of each – to open the right one. *Create a folder for each patient…* copies each patient's files
  into a folder of its own named after them (e.g. *DOE Jane (ID 12345)*), in a folder you choose (the one you opened,
  by default); the original files are left as they are. Browsers that cannot write folders get a ZIP per patient.
- **Top bar** (one row): the **patient chip** (name and scan date; click for ID, birth date, the editable name, volume
  details and *DICOM tags*) · **Open ▾** (files, folder, project, demo, recent) · **Save** · **Export ▾** (STL, project) ·
  the steps **① Reorient / ② Plan** · undo / redo · *Ruler* / *Clear* · window / level · **⚙ Settings** (mouse or
  trackpad and the trackpad guide, right-drag zoom or brightness, *Open scans directly in ② Plan* (scans and the demo
  open in ② Plan, ready to draw the curve; off: in ① Reorient), SpaceMouse, install
  app, double-click helper) · **?** (every shortcut, also with the **?** key – two balanced columns of sections, one in
  a narrow window). In a narrow window what does not fit
  moves into a **⋯ More** menu next to Settings – window / level first, then *Clear*, then *Ruler* – and comes back
  when the window is wider; the bar never wraps.
- **Left rail**: one side panel at a time – Reorient (step ①), Curve, Implants, Nerves (step ②), Segments, Scans and
  Timeline (both steps). Click the open icon again (or the arrow at the bottom) to hide the panel and give the views the full
  width. Each panel lists its objects (eye = show / hide) and below that the settings of the selected one; rarely used
  options sit in collapsed sections.
- **Guided planning**: ② Plan starts on the Curve panel, already drawing the panoramic curve (click along the arch in
  the axial view, Enter or *Finish curve*); once the curve is finished the Implants panel opens. With a curve, ② Plan
  opens on the panel used last.
- **Unsaved plan**: a dot on **Save** shows changes that are not in a project file yet. Opening another scan, project
  or the demo then asks *Save the plan first?* (*Save… / Don't save / Cancel*); closing the window or tab makes the
  browser ask whether to leave (browsers only allow their own Leave / Cancel question there – Cancel, then Ctrl+S).
  The demo volume never asks.
- **Objects** (right): every surface of the scene – bone, segments, intraoral scans, waxup, implants, abutments,
  prosthetic axes, nerves – with an eye to show / hide it (and one per group); a click on a name selects it. The
  list can be hidden to a thin strip (›) and made wider or narrower by dragging its left edge (double-click resets).
  In a window narrower than 1280 px it starts as the strip, leaving the views the room (shown there, it stays shown
  until the window is wide again).
- **Small windows** (down to 1024 × 700): with little room for the views (under 720 px), ② Plan uses three rows –
  axial and panoramic; the three cross-sections; tangential and 3D – so no tile gets too narrow for its picture.
- **Lower threshold** of the 3D surface (also used for new segment clicks): the bar along the bottom of the 3D view,
  the Segments panel, or the 3D header menu – all in step.
- **Implants, abutments and prosthetic axes are always visible in 3D**, drawn over any bone, segment, scan or waxup in
  front of them.
- **View settings in the views**: the 3D view's header has the rendering mode and thresholds (*Surface 796+ ▾*) and the
  view direction (*View ▾*); the panoramic's header has *Slab / Slice* and the thickness, slice position and
  cross-section spacing (*12 mm · sections 1 mm ▾*; 1 mm by default).
- **View headers**: each view's title and its status (level, position, angle …) sit on small dark plates, legible over
  bright bone. They never run under the view's buttons: the status moves to the second line or a shorter form, a
  narrow tile shows a short title (*Cross 1*, *Tang.*, *Pano*), and long hints along the bottom of a view wrap. On the
  phone the 3D tile's rendering label (*Surface · lo – hi*) goes where it fits – beside the title, under it, or just the
  thresholds – never over the title or the reset / full-screen buttons.
- **Status bar**: a one-line hint for the open panel, messages, and the value under the cursor. Instructions are not
  hover-only (touch screens never show tooltips): picking a tool whose tooltip says how to use it – the ruler, segment
  presets and *Click to add*, nerve tracing, the waxup's drag modes, the input and right-drag settings, the 3D
  threshold – shows that in the status bar (`src/ui/howto.ts`; the text is the control's own tooltip, or a shorter
  `data-howto` where that is too long for one line).
- **Look and motion**: graphite greys so the greyscale scan reads true; colour belongs to what is planned on it (curve,
  view planes, implants, nerves, segments). One material stands out – titanium, the implants' own: the prominent action of a
  panel, checked boxes and slider thumbs. Every panel follows the same pattern (the Waxup panel too: chosen tools in
  grey, tabs in normal case, the active one underlined in titanium). Small text comes in four sizes only, held in
  variables (`--fs-2xs` 10 px for badges and tooth numbers, `--fs-xs` 11, `--fs-sm` 12, `--fs-md` 13). Questions are
  the app's own dialogs (`src/ui/dialog.ts`), never the browser's; Settings has a gear. The logo (an implant in a hexagon, in navy and teal) sits on a white tile in
  the toolbar, the start screen and the app icon (`brand/quickdicom-logo.png`; `python3 scripts/make-icons.py` makes the
  icon sizes from it). Controls are
  drawn, not the browser's defaults (selects, check boxes, sliders filled up to the thumb, thin scroll bars); the views
  are rounded tiles on the dark window; menus and dialogs float as translucent layers over a blurred backdrop (solid
  when the system asks for less transparency). The start screen says what the app is and that scans stay on the computer. Menus grow out of their button and fold back into it, dialogs rise into
  place, a panel slides in from the rail and a maximized view grows out of its tile – all critically damped springs
  (no bounce) that can be interrupted. A quick flick in the 3D view keeps the model turning and slows it like a
  scroll; any click, wheel or key-driven view change stops it. With *Reduce motion* turned on in the system these
  become short fades (and no flick); *Increase contrast* and *Reduce transparency* are followed too.

## Features

**Import**
- Open a DICOM series as files, as a folder, or by drag & drop (folders are searched recursively).
- Uncompressed DICOM (implicit/explicit VR little endian) and compressed DICOM: **JPEG Lossless** (1.2.840.10008.1.2.4.57 /
  .70, common for CBCT), **JPEG-LS** (.80 / .81), **JPEG 2000** (.90 / .91), **RLE** (1.2.840.10008.1.2.5) and **JPEG
  Baseline** (.50) – single- or multi-frame, signed or unsigned. Compressed slices are decoded in parallel web workers
  (the WASM decoders load only when needed). File names don't matter: files
  without a `.dcm` extension (e.g. `IM000001`) and "raw" files without the 128-byte preamble/DICM header are detected
  from their content; non-DICOM files in the folder (DICOMDIR, `._*`, `.DS_Store`, text, images …) are ignored. Slices are sorted by
  position and the volume is re-oriented to patient axes (LPS). Files are read several at a time and only their
  headers are kept; the pixels of the series that opens are then read from the files again (uncompressed: just the
  frame's bytes), so memory holds little more than the volume itself – other series in the folder are never kept.
- "Demo volume" generates a synthetic phantom to try the app: a mandible (missing lower-left first molar, mandibular canals)
  and a maxilla with a palate whose teeth touch the lower teeth in occlusion, on a slightly tilted occlusal plane.
  It is computed in background workers (each a slab of slices) with a progress bar; the page stays responsive.
  **Scans panel → Demo scan → Lower jaw** adds a made-up intraoral scan of the demo's lower jaw, already aligned
  (about 310 000 triangles, made in about 2 s): the gum over the ridge with papillae between the teeth, tooth-shaped
  crowns where the phantom has teeth (incisal edges, a canine tip, premolar and molar cusps around a central groove,
  widest about 3 mm above the gum and narrower towards it), gaps between the teeth, and the edentulous space of the
  missing lower left first molar – a realistic model to design a surgical guide on (`src/demoJaw.ts`).

**Patient & DICOM metadata**
- The patient's last and first name (from the DICOM Patient's Name, `LAST^FIRST`) are shown in the patient chip (top
  bar); click it for ID, birth date and sex. The names can be edited (e.g. for anonymised scans) and are saved with
  the project and used for the project file name.
- **Names in any script**: text is read in the character set the file declares (*Specific Character Set*: UTF-8,
  Cyrillic, Arabic, Greek, Hebrew, Latin 1–5/9, Thai, Japanese, Korean, Chinese), or as UTF-8 when the bytes are UTF-8
  and nothing is declared – in the patient chip, Recent, the DICOM tags and the planning report (right-to-left names
  such as Arabic shown right-to-left). A DICOM export declares UTF-8 when needed. Names read wrongly by earlier
  versions (e.g. "ÐÐ¾Ñ…") are repaired in Recent and in saved projects.
- *DICOM tags* opens every attribute of the series' first file – tag, name, VR, value – with search (also inside
  sequences), expandable sequences and *Copy all*.

**MPR / Reorient**
- Axial, coronal and sagittal views with a linked crosshair. Hold **Shift** to make the crosshair follow the mouse.
- **Ctrl+Alt+drag** in a view (or the *Rotate* tool) rotates the other two planes around that view's axis, like 3D Slicer.
  *Straighten views* shows the rotated frame axis-aligned in all views; *Reset rotation* undoes it.
- **Crop** tool: drag the edges of the blue box in any view.
- **In 3D** too: with the *Crop* or *Rotate* tool the 3D view shows the crop box and the frame's three axes
  (red S–I, green A–P, yellow R–L, as the views). *Crop*: drag the handle on a face of the box along its axis.
  *Rotate*: drag one of the three rings to turn the frame around that axis (as the matching 2D view's rotation).
  The 3D rendering is cropped to the box as it changes; dragging elsewhere still turns the 3D view.
- **Apply rotate + crop** resamples the volume into the rotated, cropped frame (smaller and faster to work with).
  Any existing curve/implants are carried over.

**3D render** (WebGL2, in both layouts)
- GPU ray-casting with adjustable lower/upper thresholds: *Surface* (shaded iso-surface), *Translucent* and *MIP*.
  Rays jump over empty parts of the volume, and the image's resolution adapts to how fast this computer draws it
  (sharper on a fast graphics card, smooth on a slow one; coarser while the view moves, full quality a moment after).
- Automatic bone threshold from the histogram, view presets (front/back/left/right/top/bottom), drag to orbit.
- **Middle-click** any surface to make that point the centre of rotation (the view does not jump; mouse orbit, zoom and
  the SpaceMouse then pivot around it; a marker shows the centre while rotating). Middle-drag still pans.
- **Reset view** (⟲ in the 3D view, the 3D panel button, or double-click) restores the initial position and the
  rotation centre.
- Implants and abutments are drawn in 3D; the crop box clips the rendering (e.g. to hide the opposing jaw).

**Automatic segmentation (AI)** (Segments panel → *Automatic (AI) – Run…*) – see
[Automatic segmentation](#automatic-segmentation-dentalsegmentator) below: maxilla & upper skull, mandible, upper teeth,
lower teeth and mandibular canals in one go, with the DentalSegmentator model by Dot et al. (2024); or every tooth on its
own with its pulp, with the TotalSegmentator model for teeth by Wasserthal et al. (2023) –
[Each tooth and pulp](#each-tooth-and-pulp-totalsegmentator).

**Segmentation** (Segments panel → *Segment by threshold, separation cuts*; works in both steps)
- Adjust the 3D *lower/upper threshold* until the structures are separated, add a segment (*+ Maxilla*, *+ Mandible*,
  *+ Tooth*, *+ Implant*, *+ Other*) and click the structure in the 3D view or in any slice. The connected voxels within the
  threshold range are grown into a coloured 3D object (volume shown in cm³). Click more places to add disconnected parts;
  Ctrl+Z takes back a click; *Clear*, *Use current threshold* (re-grow with the current thresholds) and *Delete* are in the segment box.
- Add as many segments as needed. Clicking inside an existing segment carves the new one out of it – e.g. raise the
  threshold and click a tooth or an existing implant inside the jaw.
- Each segment has a **3D opacity** slider (in its box): see-through segments show what lies inside or behind them –
  teeth roots, canals, nerves, implants, intraoral scans. Maxilla and mandible start at 70 %, everything else opaque.
- Each segment can be recoloured and has two switches in the list: **3D** (shown in the 3D view) and **Slices**
  (tinted, with outlines, in the slices; the status bar names the segment under the cursor). **By default only nerve
  canals are shown in the slices** (the automatic mandibular canal, or a segment named nerve/canal), so the slices stay
  clear for planning; the segment being clicked with *Click to add* is shown while clicking. *Show segments in the
  slices* switches all of them off at once. Traced nerves are always drawn.
- **3D shows: Segments | Segments + scan | Whole scan** (Segments panel, the 3D view's *Surface ▾* menu, or the
  Objects list): *Segments* shows only the segments (e.g. only the maxilla); *Segments + scan* shows the whole
  rendering with the segments in their colours (the threshold works on the rest of the scan; a segment hidden in 3D
  is drawn as part of the scan); *Whole scan* renders the full CBCT as before segmenting, with the threshold working on
  it. Saved with the project. Surface, translucent and MIP rendering all follow it.
- **Separation cuts** for jaws/teeth that still touch: *Draw cut*, click points along the gap, double-click/Enter to finish.
  Drawn in the **panoramic** the cut is a curved sheet that follows the arch (ideal between the jaws); drawn in any
  **slice** it is the line extruded along the slice normal. *Reach* limits a cut to ± 2–20 mm around the slice it was
  drawn on (for a local contact) or lets it run through the whole volume. Region growing cannot cross a cut, and every
  segment is re-grown automatically when cuts change. The cut traces are drawn (orange) in all views.

**Nerve canal (inferior alveolar nerve)**
- *Trace right / left nerve*, then click the centre of the canal on the cross-sections (scroll along the curve), the
  panoramic or any MPR slice, in any order – each point is inserted where it fits along the path. The points are joined
  into a smooth tube (default Ø 2.5 mm, adjustable).
- The nerve is shown in every view: its exact cross-section/outline in planar slices, a projected band in the
  panoramic, and a yellow tube in 3D that stays visible (as a ghost) through the bone.
- While tracing, drag a point to move it, double-click a point to delete it, Ctrl+Z takes back the last one.
- Implants report their surface-to-surface distance to each nerve (the implant as it is: flat platform and apex, tapered
  side; the canal as a tube of its diameter); closer than 2 mm is flagged (⚠ in the list) – or closer than the
  implants' safety margin, while it is on and wider than that (below).

**Safety margin round the implants** (Implants panel, under the list)
- **On at 1.5 mm** at first; the box switches it off, the field sets the margin (0.1–10 mm). Kept in this browser
  as a preference (not in the plan), so it stays as set for every patient.
- Each implant (not an anchor pin) gets a **zone**: every point within the margin of the implant – its outline
  widened by the margin all round, following its shape: the taper of a tapered implant (the sides stay parallel to
  the body), a library implant's real outline from its model (collar, shoulders, threads), the margin above the
  platform and past the apex with rounded ends. It is drawn in the implant's colour in every view: a faint band
  outlined in the slices (axial, cross-sections, tangential, MPR), a dashed outline in the panoramic and a faint shell
  in 3D that shows through the bone.
- **Flagged** (⚠ in the list, a line under the selected implant, the zone drawn red, a row in the report) when two
  implants stand closer than **twice the margin** – their zones overlap; 3 mm at 1.5 mm, the usual distance between
  implants – when a **tooth root** (a teeth segment) lies inside the zone, or when a **traced nerve** comes closer
  than the margin. The distance between implants is the shortest one between their bodies, following their outlines
  (a library implant's model included); to a nerve, the same surface-to-surface distance as below.
- Nerves keep their own **2 mm** warning whatever the margin; a margin wider than 2 mm widens it (a 3 mm margin flags
  a nerve 2.5 mm away). Switched off, the nerve warning is 2 mm again.

**3Dconnexion SpaceMouse** (⚙ Settings)
- *Connect SpaceMouse* once (Chrome / Edge, via WebHID: wired, wireless and Universal Receiver models); afterwards it
  reconnects automatically. Browsers without WebHID are supported only if they expose the device as a game controller.
- Object mode – the model follows the cap: tilt / twist = rotate (any axis), push sideways = pan, pull up / push down =
  zoom. Left button = fit / reset, right button = next standard view (front, right, back, left, top, bottom).
- Speed slider and *Invert rotation* / *Invert pan / zoom*, remembered in the browser.
- The 3Dconnexion driver also turns cap motion into mouse-wheel scrolling/zooming for browsers; those wheel events are
  ignored while the cap is moved, so the two inputs do not fight. Motion is lightly smoothed.

**Implant planning**
- **Tiles**: the axial view and the panoramic on top; three cross-sections, the tangential view and the 3D view
  below – the tangential view, the one implants are planned in most, wider than each cross-section, the 3D view a
  quarter of that row. Drag the gaps between them to resize: axial / panoramic, the two
  rows, the tangential view and the 3D view (the cross-sections share the rest). The sizes are remembered; a
  double-click on a gap puts it back. ⤢ or M still maximises one view.
- Axial view: draw the panoramic curve by holding the left button and dragging along the arch (a point is placed
  every 5 mm, the stroke is lightly smoothed and the curve finishes on release), or click point by point from patient
  right to left and double-click / Enter to finish. While a curve is drawn (the first one, an added one or a
  redrawn one) the axial view takes the larger part of the window, with the other views beside it; when the curve
  is done they spring back to their tiles. The picture keeps its field of view, so the scale stays right.
  Drag control points to edit, double-click the curve to insert a point, double-click a point to remove it.
- **Several panoramic curves**, e.g. one for the maxilla and one for the mandible: *+ New curve* draws another one
  (scroll the axial view to that jaw's level first). The active curve drives the panoramic, cross-sections and
  tangential view; each curve keeps its own axial level, position, panoramic slice offset and zoom. Switch in the
  *Panoramic curves* list or by clicking a dimmed curve in the axial view; selecting an implant in the implant list
  switches to the curve it belongs to. Curves can be renamed (Maxilla / Mandible suggestions), redrawn and deleted,
  and are all saved in projects.
- Panoramic reconstruction along the curve, switchable between a thick **slab** and a thin **slice** (separate adjustable
  thicknesses; switch in the panoramic view's header). The mouse wheel in the panoramic moves the slice
  position buccal (up) / lingual (down); Alt+wheel moves the cross-sections along the curve. *Center* puts it back on the curve.
  The panoramic image is computed in background workers, so dragging a curve point or the thickness slider stays smooth:
  while the geometry keeps changing it is drawn with fewer slab samples, and at full quality a moment after.
  Implants follow the mode: in a **slice** only what the curved surface cuts of them is drawn, exactly as in the
  cross-sections (the filled section with its outline, threads and all; nothing where the slice passes beside an
  implant); in a **slab** every implant and abutment is drawn whole as a shaded 3D model, seen from the buccal side.
- Three cross-sections perpendicular to the curve, or along the selected implant's axis (adjustable spacing); each wheel notch moves them exactly 1 mm along
  the curve. The *Curve* button in the axial view shows / hides the blue curve there (curve points can only be
  edited while it is shown); the *Curve* button in the cross-sections shows / hides their blue guide lines (hidden by default).
- Tangential view: a plane tangential to the curve that rotates 360° on mouse wheel.
  When an implant is selected the view pivots around the implant axis, keeping the implant vertical.
- Implants are simple cylinders with a platform (coronal, shown as a bright band) and an apex, with a dashed line along
  the axis. *Add upper implant* (apex up) or *Add lower implant* (apex down), then click in any planning view.
- Editing in any planning view: drag the body to move; drag the side outline to change the diameter; drag the apical end
  to change the length (the platform stays fixed). Dragging is damped (half speed) for fine control, and the value
  being changed is shown live on the implant for 5 seconds – click it to type an exact value. The selected implant has two rotation handles placed beyond its ends:
  **C** (coronal) rotates around the apex, **A** (apical) rotates around the platform. With the prosthetic axis shown,
  its top (pink ring) is a handle too: drag it to move the coronal part (the implant tilts around its apex) – in any
  view, also for an implant that is not selected. In the 3D view, dragging the prosthetic axis itself moves the
  implant, like dragging its body.
- *Show prosthetic axis* (per implant): a Ø3 × 15 mm guide from the MUA top, or from the implant platform along the
  implant axis when there is no MUA. Shown as soon as an implant is placed (a parallel one takes its reference's
  setting); it can be turned off here or with the *Prosthetic axes* eye in the objects list.
- Implants are tapered by default (apex 1 mm narrower than the platform; untick *New implants tapered* for cylinders).
  Per implant: tick *Tapered* and set the apex diameter (default 1 mm narrower than the platform), or drag the
  apical half of the side outline; the coronal half still sets the platform diameter. The apex is never wider than the
  platform.
- **Undo / redo**: Ctrl+Z (⌘Z) undoes any change of the plan – implants (moves, tilts, sizes, abutments, adding /
  deleting), panoramic curves, segments (clicks, cuts, colours, opacity, automatic segmentation), nerve points, scans
  (placement, appearance, deleting) and rulers – in one unlimited history; Ctrl+Shift+Z or Ctrl+Y (⇧⌘Z) redoes. Every
  click or drag is one step, typing in a field becomes a step once you pause. Also the ↶ ↷ buttons in the top bar.
  Not part of the history: how the scan is viewed (slices, zoom, window / level, 3D thresholds, show / hide) and
  *Apply* in ① Reorient, which resamples the volume and starts a new history.
- **Show / hide**: the eye button in the implant list hides an implant (with its abutment and axis); the **MUA** button (**AB** for a library abutment)
  hides only its abutment. Hidden items are not drawn in any view (including 3D) and cannot be clicked; *Show all*
  brings everything back. Visibility is saved with the project and is not part of the undo history.
- **Implants are named after their tooth** (FDI: 36, 46, 11 …): a new implant gets the tooth at its place on the
  arch (its distance from the midline of the panoramic curve, counted in mean tooth widths, in the jaw it points
  to). The implant's box has a **tooth chart** of its jaw: click a tooth to name the implant after it (teeth of
  other implants are shown green and cannot be taken twice; undo brings the old name back). The name field below
  takes any other name (e.g. *Zygoma left*); names appear in the views, the angle table, the report and projects.
- **A click on an implant** (in a view or the Objects list) selects it and shows the Implants panel; a click
  anywhere else in a view deselects it. Tools of other panels (segment picking, cuts, nerve tracing, placing an
  implant) stop when another panel is shown, so they no longer take the clicks.
- While an implant is selected, the cross-sections follow it: they lean mesio-distally with its axis so the whole
  implant lies in them (the screen stays upright, so a buccal tilt still shows as one), and moving, tilting or resizing it re-centres the middle
  cross-section on it (scrolling to neighbouring sections stays free). Deselect it (Esc, or click anywhere outside the implants) for sections perpendicular to the
  curve again. The planning report uses the same sections.
- New implants can be placed parallel to the selected one, and any implant can be made parallel to another.
- Angulation: inclination of each implant, a pairwise angle table (per jaw), and angles between neighbouring implants in the panoramic.

**Mobile version** (`mobile.html`, opens automatically on phones)
- Open DICOM files, a project saved on the desktop (`.qdp`, with implants, segments and nerves) or the demo.
- **MPR** tab: axial, coronal, sagittal and 3D on one screen (2 × 2, or in a row in landscape); ⤢ shows one view full
  screen. *Rotate axes*: drag around the centre of a view to tilt the other two planes (like the desktop Rotate tool);
  *Straighten* and *Reset* as on the desktop.
- **Plan** tab: axial, panoramic and three cross-sections. *Draw curve*, tap along the arch (patient right → left),
  *Undo point*, *Done*; drag a curve point to adjust it, *Clear curve* to start over.
- **3D** tab: the 3D view full screen.
- **Ruler** (MPR and Plan toolbars): drag from the start to the end point, or tap the start, then the end – in any slice
  or the panoramic. Drag a ruler end to adjust it, or its line to move the whole ruler; double-tap a ruler to delete it (with a mouse: right-click it, or click it and press
  Backspace / Delete), *Clear rulers* removes all.
  Measurements are shared with the desktop version through project files.
- Touch: swipe to scroll slices (panoramic: left/right along the arch, up/down buccal/lingual; cross-sections: along the
  arch; axial planning view: level), tap to move the crosshair / pick a position, pinch to zoom, two fingers to pan,
  double-tap to fit. 3D: drag to rotate.
- Settings sheet: implant list (tap to jump to its cross-section; nerve-distance warnings), segment and nerve visibility,
  brightness/contrast, 3D mode/threshold/view presets. Implants, segmentation and nerve tracing are edited on the desktop.
- Phones are sent to it before the desktop page renders; *Full desktop version* (`index.html?ui=desktop`) is remembered on
  that phone, and *Mobile version* in ⚙ Settings (`?ui=mobile`) switches back. Memory/GPU budgets are lower on
  phones (series above ~110 M voxels are downsampled on load).

**Projects (pause and continue later)**
- *Save* (or **Ctrl+S**) writes one **`.qdp` project file** to your computer containing the CBCT voxels and the complete
  plan: orientation/rotation, crop box, window/level, panoramic curve and slice settings, implants and abutments,
  segments (clicks, thresholds, colours, visibility), separation cuts, traced nerves, measurements, zoom/pan of every
  view, the 3D camera and which view was maximized. Segments are re-grown from their clicks when the project is opened.
- *Open ▾ → Project* (or drag the file onto the page, or pick it under *Recent*) restores everything exactly as it was,
  with the side panel that was open and the implant that was selected (a plan with a curve opens without starting to
  draw one).
- Saved through the browser's save dialog (Chrome / Edge), the project is listed under **Recent** right away, and the
  next *Save* writes to **the same file again** without asking (likewise for a project opened from a `.qdp` file – the
  browser may ask once for permission to change it: allow it; if it is not allowed, the save dialog opens on that file,
  with its name, so *Save* replaces it). *Export ▾ → Project as…* (**Ctrl+Shift+S**) saves to a new file.
  Opening another scan starts a new file. (Browsers that save as a download do not give the app the saved file: there,
  each save is a new download.)
- Inside, a `.qdp` file is a normal ZIP (like `.docx`): `project.json` (plan + view state) and `volume.raw` (int16,
  little endian, x fastest; dimensions/spacing in `project.json`). Projects saved before as `.qdp.zip` open just the
  same.
- With the app installed (Chrome / Edge), **double-clicking a `.qdp` file opens the project** in it – the first time,
  Windows asks which app to use: choose **QDP** and tick *Always* (macOS: Get Info → Open with → QDP → Change All…).

**Measurements**
- *Ruler* (top bar or **R**): click the first point, then the second point on any slice – MPR, axial, cross-sections,
  tangential, or the panoramic (distances on the developed panoramic surface). The tool then switches off; ruler ends can
  be dragged at any time to adjust them, and **dragging a ruler's line moves the whole ruler** (same length, one undo
  step; a plain click only selects it). To remove a ruler: **right-click it**, or **click it** (it is highlighted) and
  press **Backspace / Delete** – also once the mouse has moved on; hovering it and pressing Delete, or double-clicking it,
  works too. Esc or a click elsewhere lets a selected ruler go; a right-drag that starts on a ruler still zooms.
  *Clear* removes all, Esc cancels a ruler in progress. A ruler shows on the slice it was drawn on.
- Abutments: generic multi-unit abutments (straight, 17°, 30°) with 1–5 mm gingival height and adjustable rotation –
  or, for an implant of a library model, the library's abutments that fit it (see *Implant libraries*).
  Profile: Ø3.5 mm at the implant widening to Ø4.8 mm at the gingival level, then a 2.5 mm head tapering to Ø3 mm,
  followed by a Ø3 × 15 mm prosthetic axis (shown translucent, not clickable) along the abutment direction; *Auto-align* picks angulation + rotation that bring the abutment closest to vertical. Abutment-to-abutment
  angles are listed next to the implant angles.

**Mac trackpad** (⚙ Settings → Input → Trackpad; chosen automatically on a Mac, with a built-in *Trackpad guide* shown on first visit)
- Two-finger swipe: scroll slices (smoothly, ~28 px per slice); panoramic: up/down = slice position, left/right = along
  the curve; tangential: rotate; 3D: orbit.
- Pinch: zoom (Chrome/Firefox ctrl+wheel and Safari gesture events). ⌘ + swipe: pan. ⇧ + swipe: brightness/contrast.
- Two-finger click-drag = right-drag. ⌥⌘ + drag rotates MPR planes (Control-click is treated as a modified click).

**Every view**
- Maximizing / restoring a view (or resizing the browser window) keeps its field of view, so the image scales with the
  window instead of needing to be zoomed again.
- A vertical scroll bar on the right of each 2D view: slice position (MPR), level (planning axial), position along the
  arch (cross-sections), buccal/lingual slice position (panoramic, ±15 mm) and angle (tangential). Click to jump, drag
  to scroll; down moves the same way as the mouse wheel. Works with touch on phones.

**Common mouse controls**: wheel = scroll / navigate · Ctrl+wheel or right-drag (down = in, up = out) = zoom;
⚙ Settings can make right-drag adjust brightness/contrast instead · Shift+drag or middle-drag = pan ·
Alt/middle-drag = pan (also Shift-drag outside the MPR) · F = fit all views ·
M or the ⤢ button = maximize/restore a view · Esc = cancel / deselect / leave the segmentation tool ·
Enter = finish a cut · Del = delete selected implant.

## Automatic segmentation (DentalSegmentator)

*Segments* panel → **Automatic (AI) – Run…** segments the **maxilla & upper skull**, the **mandible**, the
**upper teeth**, the **lower teeth** and the **mandibular canals** of a CBCT or CT with
**[DentalSegmentator](https://doi.org/10.1016/j.jdent.2024.105130)**, the open deep-learning model by Gauthier Dot et al.
It runs entirely in the browser (ONNX Runtime Web – on the graphics card with WebGPU in Chrome / Edge, otherwise on the
CPU); the scan is never uploaded. The model (62 MB) and the runtime are served by this app's own site (no other
server, CDN or Zenodo at run time), downloaded on first use, checked (SHA-256) and kept in the browser cache – later
runs work offline.

- **Region**: the whole scan or the crop box (faster; the network still sees 10 mm of context around the box and
  writes labels only inside it).
- **Jaws**: both, or only the *maxilla* (maxilla & upper teeth) or only the *mandible* (mandible, lower teeth and
  canals). For one jaw the scan is split at the occlusal plane – found automatically from the enamel of the crowns,
  or from the gap between the ridges without teeth – and only that side (plus 6 mm past the plane) is computed: on a
  usual field of view about a third of the tiles. The other jaw's automatic segments from an earlier run are kept,
  so the jaws can be segmented one after the other.
- **Quality**: *Standard* uses overlapping tiles exactly like nnU-Net (tile step 0.5); *Fast* uses non-overlapping
  tiles (about 4× quicker; on a test CBCT the result agreed with Standard at Dice 0.94–0.98).
- The run happens in a background worker with progress, time estimate and *Cancel*; *Run in background* lets you keep
  working.
- The dialog names the graphics card that will be used. **Laptops with two GPUs**: Chrome / Edge on Windows use the GPU
  that Windows assigns to the browser program, not the one a web page asks for, so they often run on the slow integrated
  Intel graphics. Simplest: the **Windows app** (below) is a program of its own and uses the NVIDIA card by itself.
  In the browser: Windows assigns GPUs per program and the installed app runs inside its browser, so to give **only
  this app** the NVIDIA card, install it from **Microsoft Edge** and set just Edge to *High performance* in Windows
  *Settings → System → Display → Graphics* (Chrome stays on the integrated graphics); run the double-click helper again
  so it opens scans in the Edge copy (it prefers the Edge copy when the app is installed in both browsers). The dialog
  shows these steps (and the Windows app) when it detects integrated Intel graphics.
- **On Windows, in the browser, on the CPU or the integrated Intel graphics** the progress window warns for the whole
  run that it is slow there and that the Windows app (with a download link) uses the laptop's NVIDIA / AMD card by
  itself – many times faster; the warning stays on the *Run in background* pill and is repeated in the result's message.
- **The mandibular canals become nerve paths**: right after the segmentation, a nerve path is traced along each canal
  (one per side, with the canal's diameter; sides that already have a traced nerve are left alone) and the canal
  segment is removed – the nerves are what the implant distance warnings use. Check them on the cross-sections; they
  can be edited like traced nerves. (When no path can be made from it, the canal stays as a segment.) The segments
  and the nerves are one undo step.
- The result appears as ordinary segments (marked *AI*): show / hide, recolour, rename, delete, add parts by
  clicking, use them as the CBCT surface when aligning intraoral scans, and export them with *Export STL*. Their
  surfaces are smooth (the network's class margins are interpolated, not the voxel staircase). They are saved in
  projects and follow *Apply rotate + crop*. Running it again replaces the previous automatic segments. Afterwards
  the 3D view shows the segments without the bone outside them (*Segments + scan* or *Whole scan* bring the rest of the
  CBCT back), so only the segmented structures remain (the jaws slightly see-through); the segments are not tinted in
  the slices (switch them on with *Slices*), where the nerves are drawn.

### Each tooth and pulp (TotalSegmentator)

The second choice in the dialog, **Each tooth & pulp**, segments every tooth on its own, numbered (FDI 11–48), the
**pulp**, **crowns and bridges** and **implants** in the scan, with the model for teeth of
**[TotalSegmentator](https://github.com/wasserth/TotalSegmentator)** (Wasserthal et al.). Like the other model it runs in the
browser and in the Windows app, on the graphics card when there is one, and the scan is never uploaded; it is 62 MB,
downloaded on its first use (the Windows app has both models inside).

- It first looks at the whole region once on a coarse grid to find the teeth, then segments them with 10 mm around them –
  usually about 10 tiles in all.
- **The two models combine**, in either order: the single teeth take the place of the *Upper teeth* / *Lower teeth* in one
  piece, the jaws, canals and nerves stay; running the jaws again keeps the single teeth.
- In the *Segments* list a jaw's teeth are one row that opens (▸) to the single teeth; its *3D* and *Slices* switches are for
  all of them. *Export → STL files* offers each tooth and a jaw's teeth in one piece; aligning an intraoral scan uses a
  jaw's teeth and crowns together.
- **Pulp: lower teeth, and some upper molars.** The model never finds the pulp of the upper incisors, canines, premolars and
  wisdom teeth: the accuracy recorded in it is 0 there (lower teeth 0.84–0.91, upper first and second molars 0.76–0.89, Dice).
  It works on a 0.5 mm grid: the chamber and wide canals, not thin root canals; root fillings may be taken for pulp.
- Metal can split or cut a tooth. Two parts of one tooth with two numbers (a cut through the tooth, not a contact) are
  joined, and crumbs away from a tooth are dropped. **Check the numbers and outlines.**

**Credits – please cite when you use the results:**

- Wasserthal J, Breit HC, Meyer MT, et al. TotalSegmentator: robust segmentation of 104 anatomic structures in CT images.
  *Radiology: Artificial Intelligence* 2023;5(5):e230024. doi:[10.1148/ryai.230024](https://doi.org/10.1148/ryai.230024)
- Model weights: [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), task `teeth` –
  [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0). The copy in `public/models/totalsegmentator-teeth/` is converted to
  ONNX with half-precision weights (all changes in the README there; conversion scripts in `tools/totalsegmentator/`).
- Training data (by the model's authors): ToothFairy3 – Bolelli F, et al.
  [Segmenting Maxillofacial Structures in CBCT Volumes](https://openaccess.thecvf.com/content/CVPR2025/html/Bolelli_Segmenting_Maxillofacial_Structures_in_CBCT_Volumes_CVPR_2025_paper.html).
  *CVPR* 2025. The [dataset](https://toothfairy3.grand-challenge.org/dataset/) is reported to be for **non-commercial use**
  ([CC BY-NC-SA](https://creativecommons.org/licenses/by-nc-sa/4.0/)). Quick DICOM Planning is free and non-commercial; ask the
  authors before any commercial use of this model.
- nnU-Net (Isensee et al. 2021), as below.

### Desktop AI service (the full model, Windows) – not offered

**Not offered in the app any more** (the web version of the model is used everywhere – website and Windows app);
the code below is kept working for development and is reached with `?ai=service`. With it, the dialog's **Runs on**
choice offers, next to *This browser*, the **Desktop AI service**: the original DentalSegmentator
weights in the **official nnU-Net v2** on this computer – full precision and mirrored passes (each tile is also computed
flipped, up to 8 times, and averaged), so the result is the same as the model's 3D Slicer extension – on an **NVIDIA
graphics card** (CUDA) when there is one. The web version in the browser stays as it is; on a test CBCT it agrees with
the official prediction on 99.92 % of the voxels, so the desktop service is mainly for the exact official result and
for speed on an NVIDIA card (also on laptops where the browser is held to the integrated graphics).

- **Install once**: download [`Install-QDP-AI.cmd`](public/windows/Install-QDP-AI.cmd) (linked in the dialog) and run
  it. For the current user only, no admin rights: it installs Python (with [uv](https://github.com/astral-sh/uv)),
  PyTorch – with CUDA when an NVIDIA card is found: the build is chosen by the card's generation (the newest cards,
  e.g. RTX 50, need CUDA 12.8 or later, the oldest 12.6 or earlier) and **checked by running a small 3D network on the
  card**, trying the next build when one does not run – and nnU-Net into `%LOCALAPPDATA%\QuickDICOMPlanning-AI` (about
  3 GB with NVIDIA support, 1 GB without), downloads the model from Zenodo (230 MB, checked against the checksum Zenodo
  publishes), checks the service once and registers a `qdp-ai:` link with Windows. Running the installer again updates
  it; `uninstall.cmd` in that folder removes it.
- **Runs only while it is needed**: the service is not running in the background (it does not start with Windows).
  *Start* in the dialog starts it through the `qdp-ai:` link – the browser asks once whether the page may open it (it
  may name it *Python*): allow it, and tick *Always allow*. It answers within seconds and loads PyTorch and checks the
  card meanwhile (the dialog waits). It **closes itself about 20 s after the app has the result** – freeing the
  graphics card – (a further region within that time uses it while it still runs), and 5 minutes after starting when
  nothing is sent to it. Start menu → *Quick DICOM Planning* → *Stop QDP AI service* stops it at once. An installation
  from before version 1.3 started with Windows and kept running: run the installer again to change it.
- **Private**: the service listens on `127.0.0.1` only and answers only this app's pages; the scan region goes there
  and the labels come back – nothing leaves the computer. The browser may ask once to let the page reach the
  computer's own service (*local network access*): allow it.
- **Use**: choose *Desktop AI service* (remembered); the dialog shows the graphics card it runs on. Region and jaws work
  as in the browser; the quality is always nnU-Net's own (overlapping tiles, mirrored passes). Progress, *Cancel* and
  *Run in background* as before; the result becomes the same AI segments (and nerve paths along the canals).
- How it works: the region goes to nnU-Net in SimpleITK's axis order with its spacing; nnU-Net does its own
  preprocessing, sliding window and resampling, and returns per voxel the class and the margin between the best two
  classes (from its probabilities), which the app puts on its label grid like the browser engine's result. The service
  is one Python file, [`public/windows/ai/qdp_ai_server.py`](public/windows/ai/qdp_ai_server.py) (`GET /status`,
  `POST /segment`, `GET /jobs/<id>`, `GET /jobs/<id>/result`, `DELETE /jobs/<id>`, `POST /quit`; `--stay` keeps it
  running); without an NVIDIA card it runs
  on the CPU – correct, but slow. If the card cannot run the model with the installed PyTorch (*no kernel image is
  available for execution on the device*), the service says so – the dialog shows it, with the advice to run the
  installer again – and runs on the CPU instead; a CUDA error during a run repeats that run on the CPU.

Fidelity: the pre- and post-processing of nnU-Net is re-implemented (crop to the non-zero region, resampling to the
model's 0.43 × 0.31 × 0.43 mm grid, CT normalisation, sliding window with Gaussian weighting, logits resampled back
before the argmax). On a public test CBCT (3D Slicer's *PreDentalSurgery* sample) the browser version agreed with
the official nnU-Net prediction on 99.92 % of the voxels (Dice 0.986–0.992 for bone and teeth, 0.968 for the canals).
Like any automatic method it can be wrong (metal artefacts, unusual anatomy, low dose) – **check every segment**.

**Credits – please cite when you use the results:**

- Dot G, et al. DentalSegmentator: robust open source deep learning-based CT and CBCT image segmentation.
  *Journal of Dentistry* (2024). doi:[10.1016/j.jdent.2024.105130](https://doi.org/10.1016/j.jdent.2024.105130)
- Model weights: Dot G. *DentalSegmentator nnU-Net pretrained model for CBCT image segmentation.* Zenodo (2024).
  doi:[10.5281/zenodo.10829675](https://doi.org/10.5281/zenodo.10829675) – licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The copy in `public/models/dentalsegmentator/` is converted
  to ONNX with half-precision weights (see the README there for all changes; conversion scripts in
  `tools/dentalsegmentator/`).
- Isensee F, Jaeger PF, Kohl SAA, Petersen J, Maier-Hein KH. nnU-Net: a self-configuring method for deep
  learning-based biomedical image segmentation. *Nat Methods* 2021;18(2):203-211.
  doi:[10.1038/s41592-020-01008-z](https://doi.org/10.1038/s41592-020-01008-z)
- The same model for 3D Slicer: [SlicerDentalSegmentator](https://github.com/gaudot/SlicerDentalSegmentator).

## Implant libraries (② Plan → Implants panel)

Besides the generic implant (any diameter, length and taper), the *Implant* selector can offer the implant models of an
**implant library file** (`.qdplib`) that you import – for example open-source or generic implant models. None is
included: neither the website nor this repository provides an implant library. Choose the library's range, the system
and the size: the implant keeps its platform where it is and takes the model's shape.

- **Importing a library** (*Implant library* at the bottom of the Implants panel → *Import library file…*, the
  *Import an implant library…* entry of the *Implant* selector, or drop the `.qdplib` file on the viewer): it is
  kept in this browser – the catalogue and every implant load instantly, also offline. *Remove* takes it out of
  the browser again. Plans keep their implants' models either way: without the library they are drawn as generic
  implants of the same size until it is imported again. With no library imported the *Implant library* section
  starts collapsed (its summary says *None*), so it does not push the implant's controls down.
- **Library versions**: each library file carries a version number. Importing a newer version replaces the older one
  (the new version is stored next to the old one, which is dropped once the import is complete); importing an older
  version, or the same one again, asks first.

- **Drawn as the model**: the 3D view shows its mesh (threads, collar, connection); where bone, a segment, a scan or
  the waxup covers it, it is shown through them as before. The slices show the cut through the mesh, the panoramic its
  outline across the arch.
- **Sizes**: dragging the side or the apical end of the outline steps through the sizes of the same system (diameter
  or length, keeping the other as close as possible).
- **New implants** get the model chosen last (or the one set under *Defaults for new implants*); *Generic* goes back
  to free sizes.
- **Abutments**: an implant of a library model offers *None*, the generic MUAs and the library's abutments that fit
  that model (*Library: <system>* in the abutment selector); a generic implant offers only the generic MUAs. A library
  abutment sits in the implant's connection as its file was made, with its own angulation and gingival height (shown
  under the selector), and behaves as the generic one everywhere: slices, panoramic, 3D, the Objects list, hide / show,
  rotation around the implant axis, *Auto-align* (only its rotation – its angulation is its own), its prosthetic axis
  (from where its screw channel opens, along its direction, dragged in 3D like the generic one), angles between
  implants, STL export (its mesh, named after it), the PDF report, projects and undo. Changing the implant to a size the
  abutment does not fit turns it into a generic MUA of its angulation and height. A plan opened without the library
  keeps the abutment by name and draws it as such a generic MUA, as implants are drawn as generic ones. With an angled
  library abutment the implant's mesh turns with it (in every view and in the STL), so that the abutment stays seated in
  the implant's hex; the PDF report then says that the implant has to be placed with its hex turned that way.
- Nerve distances, hit testing and the see-through view use a cone that encloses the implant's part in bone.
- STL export writes the implant's mesh (and a library abutment's). Projects remember the model.

### Library creator (Implant library → *Library creator…*)

Build a library file from your own STL files, or edit one, in the app – nothing is uploaded. The models you import are
your own responsibility: you need the right to use them.

- **Start**: *New*, *Open file…* (a `.qdplib` from the computer) or *Open imported* (the library imported into this
  browser). *Merge file…* brings another library file into the open one: ranges and systems are matched by name, and
  where both hold the same size (range / system / size label) or the same abutment, it asks – *Keep this one*,
  *Replace* or *Keep both* (the new one as “… (2)”), with *Do the same for the other duplicates*. Cancelling leaves the
  library as it was.
- **Implants from STL files**: *Add implants…* (many files at once), *Add folder…*, or drop them on the creator.
  Folders laid out as the build script expects – `<Range>/Implants/<System>/[<prefix> ]<d> x <L> mm.stl` – give the
  range, system, prefix, diameter and length; single files named `4.1 x 10 mm.stl` give the size and go into the
  selected system. Every field can be corrected. Files are read and reduced in background workers (to at most 5,000
  triangles, as the script does; a 600,000-triangle thread-level file takes about 2 s) with progress at the bottom, and
  what the app needs is measured as the script measures it: platform level, length, widest diameter in bone, apex
  diameter, connection height.
- **Files not in the library frame** (platform at the origin, axis along z, coronal +z): each implant is shown in a 3D
  preview with its axis and platform marked. Where a file is not in that frame its axis is detected from its shape (the
  axis that stands out, pointing to the wider – coronal – end) and the implant is flagged **!** to check. Corrections:
  *Units* (a file that is clearly not in millimetres – centimetres, inches, metres, micrometres, judged against its
  nominal length – is scaled and flagged), *Axis* (as in the file, detected, or the file's x / y / z axis), *Flip end
  over end*, *Platform level*. *Same corrections for all sizes* (on the system) gives all sizes the first one's.
- **Abutments**: *Add abutments…* adds STL files to the selected system, or they come with a folder as
  `<Range>/Abutments/<System>/[<prefix>/]<name>.stl` (a prefix folder: the sizes with that prefix). Abutment files are
  in the frame of their implants' files, seated in the connection – no alignment is needed: they take the corrections
  of the implant they are shown on and sit on its platform. Each has a name, optionally its angulation and gingival
  height (read from names like “Angled 17° GH3”), fits all sizes of its system or the ones ticked, and has its
  prosthetic axis – derived from the mesh (the centre of its flat top face, along its normal), shown in magenta, and
  editable (start x / y / z, tilt and its direction; *Derive from the mesh* goes back). The preview shows it on an
  implant it fits (*Shown on*), so a bad seating shows before saving.
- **Anchor pins** (*Add pin*, or a folder's `<Range>/Pins/<name>.json`): per range – diameter, length and
  the sleeve that guides each (name, bore / outer Ø, height, the distances it allows, from where the
  pin enters the bone). Planning offers them for any pin.
- **Guide sleeves** (*Add sleeve*, or a folder's `<Range>/Sleeves/<System>/[<prefix>/]<name>.json`): the metal
  inserts of a surgical guide, per system: bore and outer Ø, height, the **platform distances** they
  allow (from the implant platform to the sleeve's bottom), the sizes they fit (all, or the ones
  ticked; a prefix folder: the sizes with that prefix), and optionally their **shape** (an STL in the
  sleeve's own frame: axis along z, bottom at z = 0 – *Add shape…*). The preview shows the sleeve on an
  implant it fits, at its first platform distance.
- **Editing**: rename (the fields on the right; double-click a row), reorder (↑ ↓) and delete (×) ranges, systems,
  sizes, abutments and sleeves; + Range / + System. Closing, *New*, *Open* or leaving the page with unsaved changes asks first.
- **Save library file…** checks the library (names, duplicates, abutments that fit no size) and writes the next
  version – one more than the version it was opened or merged from and the one in use – then offers to use it in the
  app straight away (as an import of that file).
- The creator is loaded when first opened (and is part of *Download everything for offline use*).

### Library file format and the build script

- A library file is a ZIP with `index.json` (the catalogue and its library version) and one compressed mesh file per
  system (`src/libraryFormat.ts` describes it; the meshes are in the frame above, positions in 1/500 mm). **Format
  version 2** adds abutments per system (in `index.json` and in the system file): name, the sizes it fits (or all),
  angulation, gingival height, height and prosthetic axis; files of format version 1 (implants only) import
  unchanged, and a file of a newer format asks to update the app. **Format version 3** adds guide
  sleeves per system: name, the sizes they fit (or all), bore / outer Ø, height, the platform distances
  they allow and, when there is one, their shape (`shape: true`; the mesh in the system file); and
  anchor pins per range (in `index.json`: diameter, length and their sleeve). Version 1 and 2 files
  import unchanged.
- The library creator, `scripts/make-implant-library.py` and the tests' `scripts/make-test-implant-library.mjs` write
  the same format; a unit test builds the same library with the script and with the app's writer and compares them
  (it needs Python with numpy, and runs in CI).
- **Build script**: `python3 scripts/make-implant-library.py <folder> <output>.qdplib` (needs `numpy`, and `pyfqmr`
  to reduce meshes) reads `<folder>/<Range>/Implants/<System>/[<prefix> ]<d> x <L> mm.stl` and, for abutments,
  `<folder>/<Range>/Abutments/<System>/[<prefix>/]<name>.stl` (in the frame of the system's implant files; moved to
  the platform of the first size they fit) and, for guide sleeves,
  `<folder>/<Range>/Sleeves/<System>/[<prefix>/]<name>.json` – `{"inner": 5, "outer": 5.8, "height": 5, "offsets": [4, 6]}` –
  with its shape as `<name>.stl` beside it when there is one; anchor pins as `<folder>/<Range>/Pins/<name>.json` –
  `{"diameter": 1.5, "length": 15, "sleeve": {"name": "Pin sleeve", "inner": 1.55, "outer": 3, "height": 5, "offsets": [2, 3, 4]}}`. Meshes are decimated to at most 5,000 triangles and the platform / apex /
  connection measured on the mesh, as the creator does. Each build is the next version (one more than `--previous` or
  the output file, or `--library-version N`). `.gitignore` keeps `*.qdplib` out of the repository.
- The tests use a small made-up library (*Testco*, `scripts/make-test-implant-library.mjs`), and made-up STL files for
  the creator.

## Testing

The **Testing** panel holds the tools that are still under development. Opening it shows a lock screen (*This module is
under development*) with a password field; the password is `2255`. A wrong password says so and the panel stays locked;
once unlocked it stays unlocked until the browser tab is closed. This is a simple gate for unfinished tools, not
security. Inside:

- **Surgical guide** – see [Surgical guide](#surgical-guide).

## Surgical guide

A surgical guide is designed in the app: guide tubes on the implants, the sleeves and anchor pins of an
implant library, then – step by step in Testing → Surgical guide – the passive model the guide sits on, its
supports (contact surfaces on the teeth or a margin), the guide itself (a frame or a shell), finishing,
and a print-ready export.

> **The guide designer is part of the Testing module** (see [Testing](#testing)): it is locked while it is under
> development. While locked, nothing of the designer is reachable – not its panel, not the guide export
> (Export menu), not the calibration pieces (Implant library, Guide tube) – and its code is not loaded. A
> project holding a saved guide still opens: its guide is kept in the file untouched and is neither shown
> nor built until the module is unlocked. Guide tubes, sleeves and anchor pins (Implants panel, the
> library) are not locked.

### Guide tubes (② Plan → Implants panel → Guide tube)

- **A tube per implant**: *Guide tube on this implant* puts the cylinder that leads the drill on the
  selected implant's axis. Set its **bore Ø** (the drill's), **outer Ø**, **height** and its distance
  **platform → bottom**: from the implant platform, along the implant axis, to the **bottom** of the
  tube (the end facing the gum) – the panel says so, with a small diagram. A new tube starts from the
  last one set (2.2 / 5 mm, 5 mm high, 5 mm above the platform at first).
- **Drawn everywhere implants are**: cut (with its bore) in the slices, cross-sections and tangential
  view, in the panoramic (cut in *Slice*, whole in *Slab*), and in 3D – also through bone, teeth and
  scans, as implants are. Listed under **Objects → Surgical guide** (hide / show), saved with the
  project, part of undo / redo, in the **STL export** (an exact hollow cylinder) and in the **report**
  (its own section on the implant's page).
- **Library sleeves**: for an implant of a library model, *Type* offers the guide sleeves of the implant
  library that fit that model (format 3, below); a generic implant has only custom tubes. A tube built
  around a sleeve takes the sleeve's **outer Ø as its seat** (shown as *Seat Ø*), the sleeve's height,
  and one of the **platform distances the sleeve allows** (a choice instead of a number); its outer Ø
  leaves a 1.2 mm wall at first and can be changed. The tube shows the sleeve's nominal size – how
  tightly the sleeve fits its seat is set when the guide is exported. The **sleeve is its own part**
  (metal grey; its library shape with its collar where the library has one, else a plain tube),
  hidden and shown on its own under Objects, exported as its own STL and listed in the report. A
  size the sleeve does not fit makes the tube custom again, its bore the sleeve's (undo brings the
  sleeve back); a plan opened without its library keeps the sleeve by name and size.
- **Collisions** are flagged (⚠ in the implant list, the tube outlined red, the Guide tube section
  says what with): a tube that runs into **another tube**, into the **scan** it would sit on (an
  aligned intraoral scan), or into a **neighbouring tooth** – a teeth segment (the automatic
  segmentation's teeth, or a segment named tooth / teeth) or a wax-up tooth other than the implant's
  own.

### Anchor pins (② Plan → Implants panel → + Anchor pin)

- **Placed freely**: *+ Anchor pin*, then click where the pin enters the bone (in the jaw of the selected
  implant, or the lower jaw); move and tilt it like an implant. Its **depth in bone** – from where it
  enters to its tip – is set in its panel (the tip stays where it is). Pins are named *Pin 1, 2 …*,
  marked *PIN* in the list, drawn in their own colour (violet) everywhere implants are, listed apart
  under **Objects → Anchor pins**, left out of the implant angles, exported as STL (*Anchor pin …*)
  and listed in the report (type, size, depth, tube, what they come close to).
- **Custom or from the library**: a custom pin has its own diameter and length (Ø 1.5 × 15 mm, 8 mm
  deep at first) and, ticked under *Guide tube*, a custom tube – a bore for the pin (its Ø + 0.1 mm),
  measured from **where the pin enters the bone** to the tube's bottom (*Entry → bottom*). A pin of the
  implant library takes its diameter and length, and its tube is built around **its sleeve** (seat,
  height and the distances the sleeve allows).
- **Flagged** (⚠ in the list, said in its panel and in the report) when it comes within 2 mm of a traced
  nerve, within 1 mm of an implant, or within 1 mm of a tooth root (a teeth segment).
- Saved with the project and part of undo / redo, as implants are.

### The guide workspace and its steps (Testing → Surgical guide)

The **Guide** panel loads the guide designer when it is first opened (it is part of the offline
download) and enlarges the 3D view; its tools work there. With the panel open on a guide the 3D view is the
**guide workspace**, framed on the model when it opens: it shows the model the guide sits on, the guide, the
tubes, sleeves and pins. The CBCT's surface (bone, segments), the other scans (an opposing jaw) and the waxup
are hidden, each with a switch under the steps (*Guide*, *Model*, *CBCT surface*, *Other scans*); *Model*
hides the scan and everything drawn on it (the passive model, undercuts, contact surfaces, windows), to look at
the guide alone or at its fitting surface. Leaving the panel shows everything as before. (A guide on a segment
keeps the CBCT surface: it is its model.)

Start a **frame guide** (contact surfaces on the teeth joined by bars along the arch) or a **shell guide** (a
shell over the teeth inside a margin). The guide is then designed in **six steps**, one on screen at a time,
with *Back* / *Next* (or a click on a step's number): **1 Model**, **2 Tubes**, **3 Supports** (*Margin* for a
shell), **4 Build**, **5 Finish**, **6 Export**. The tools of a step work in the 3D view; while a tool is on,
a click on the model is the tool's (it never picks an implant or pin behind it). The demo has a matching
made-up lower-jaw scan (Scans panel → *Demo scan*: tooth-shaped crowns, gaps between the teeth, a gum line and
the edentulous space of the missing first molar) to try it on.

**1 – Model and path of insertion**

- **Sits on**: an **aligned intraoral scan** of the jaw (the first choice), another aligned scan, or a
  **segment** of the CBCT (its surface). Without either, the panel says to align a scan first.
- **Offset**: the clearance between the guide and what it sits on (0.1 mm at first). **Detail**: the grid
  of the passive model and the guide (0.15 / 0.2 / 0.3 mm).
- **Path of insertion**: the direction the guide is seated along. **Suggested** at the start (*Suggest*
  again any time): among directions within 25° of the occlusal one, the one that leaves the least undercut.
  *From the view* takes the direction the 3D view looks along; *Occlusal* the occlusal direction. Or **drag
  the arrow's round handle in 3D** (within 45° of the occlusal direction): while it moves, the **undercuts
  are shaded on the model live** (a quick coarse look at the scan, its area in the arrow's label); on release
  the passive model is made along the new path.
- **The passive model**: everything the guide could not slide past along the path is blocked out and the
  surface moved out by the offset. Small holes in the scan (up to 0.6 mm across) are closed first, and no
  point of the scan is ever left outside it, beside steep crowns too. Shown in 3D (mint, see-through) as a
  closed solid – walls straight down along the path to a flat base under the scan's lowest point, so its
  edges never hang loose – with the **undercuts** (red) and the area blocked out; each can be hidden. Made in a background worker with progress, again whenever a setting
  changes, the scan is aligned again or the segment changes. From here on the guide **never enters it**, and
  its fitting surface lies on it.

**2 – Tubes and pins**: every implant and pin with a guide tube in the guide's jaw, each ticked on or off.
Every tube sits in a **housing**: a collar of a set **wall** thickness (1.2 mm at first) round the tube, with a
flat top level with the tube's top, blended smoothly into the guide and carried down to the model. A tube
that reaches into the passive model is flagged (the guide is cut there; raise the tube).

**3 – Supports (frame guide): contact surfaces**

- **Suggested** for a new frame guide: the tooth next to each tube on both sides along the arch.
- **Click teeth**: a click on a tooth gives it a **contact surface** that covers its occlusal surface and wraps
  over the cusps down to the set **depth** (3 mm at first), stops at the gaps to the neighbouring teeth, and
  never goes below the tooth's widest part along the path. A second click takes it off. **Thickness** of the
  contact surfaces: 2 mm at first.
- **Paint** / **Rub out**: drag over the model to paint contact surface – on teeth or on soft tissue – with a
  brush of a set radius, or to rub painted surface out. A drag that starts off the model turns the view.
- The contact surfaces are shown on the model (blue) and listed; *Remove* clears them (Ctrl+Z brings them back).

**3 – Margin (shell guide)**

- **Suggested** for a new shell guide: the margin follows the teeth along the arch at a set height **below the
  cusps** (4 mm at first) on the buccal and the lingual side, over a chosen number of **teeth each side** of
  the implants (2 at first, up to 4) or the **whole arch**; changing either suggests it again. Across the
  edentulous space it runs on the gum, widened round each tube.
- **Edit margin**: **drag a point** to move it, **click the line** to add a point, **right-click a point** to
  remove it; with no margin, click points round the teeth and close it on the first point (or Enter).
  Every point lies **on the model**, and the line between two points follows the model's surface – it never
  runs through the air.

**4 – Build and settings**

- **Frame guide**: the tubes, pins and contact surfaces are ordered **along the dental arch** and
  neighbours are joined by **wide, flat bars** (**width** 4 mm and **height** 2.5 mm at first) that run along
  the arch over the model, carried on it, never through it; no bar cuts across the tongue space. A housing
  with neighbours on both sides is joined on both sides, so the frame is **braced**: removing any one bar
  leaves every such housing held. The panel says how many bars join how many parts, and flags a housing held
  from one side only or not at all. **Add a bar** puts a bar where you click points on the model (Enter or a
  click on the last point finishes it) – for a **cross-arch bar** for stability; bars by hand are listed and
  removed one by one.
- **Shell guide**: the shell has an **even thickness** (2 mm at first) over the model inside the margin, a
  smoothed outer surface and a **rounded border**; the housings are merged in with smooth transitions, and
  material bridges the edentulous space between a housing and the shell.
- **Built automatically** in the background worker after every change (with progress), shown in 3D (cream)
  and in the slices, listed under **Objects → Surgical guide** (*Guide*, *Passive model*, *Undercuts*), each
  hidden and shown there or in the panel. The panel says when the guide is one piece, or how many pieces.
- **Protected**: the housings and tubes are added after everything else (nothing fills, moves or deforms
  them), then the passive model is taken away, then every **bore** (the tube's inner Ø, a sleeve's seat) as a
  cylinder through the whole guide and the **drill's way in** above each tube's top – so both stay clear.
- **Surfaces** are smoothed and rounded (a blended distance field, its free surface smoothed with the
  fitting surface, bores and housings held), and the mesh is **reduced** for printing without losing what
  is exact: no vertex moves, the bores and seats keep every vertex, the fitting surface is reduced only
  where its triangles still lie on the passive model, and a housing's flat top stays flat. At most
  **200 000 triangles**, flat areas reduced within 0.03 mm. 200 000 triangles is a binary STL of about 10 MB,
  which every slicer loads without trouble; 0.03 mm is finer than a resin printer's pixel (0.035 – 0.05 mm),
  so the reduction cannot be seen in a print. A guide still over 200 000 triangles is reduced with a
  coarser tolerance on its free surface (doubled up to three times, to 0.24 mm). On the demo scan: a frame guide about 45 000 – 80 000
  triangles, a shell over 2 teeth each side about 100 000, a whole-arch shell 200 000.

**5 – Finishing**

- **Inspection windows**: click a tooth for an opening in the guide over its top, to see that the guide is
  seated; a second click closes it. A window never cuts a housing or a bar that holds one.
- **Add**, **Remove**, **Smooth**: drag over the guide in 3D; the brush size is a setting (1.5 mm at first).
  A drag that starts off the guide turns the view as usual.
- After every edit the guide is fitted to the passive model again and the tubes, seats, bores, pin channels
  and the drill's way into each tube are cut again last, so no stroke can fill, move or bend them. If a
  removal cuts the guide in two, the panel says so.

**6 – Export**: a summary (type, tubes, kinds of seat, one piece or not, triangles, the last export), the
guide export and calibration pieces (below), and *Delete guide* (Ctrl+Z brings it back).

Everything – the steps' settings, contact surfaces, paint, margin, bars, windows and strokes – is saved with
the project and part of undo / redo. Guides saved by earlier versions open with their contacts, areas and
bars carried over (contact points become tooth contact surfaces, areas painted surface, bars bars by hand).

### Export for printing (Export → Surgical guide (STL), or Testing → Surgical guide → step 6)

- The guide as one **watertight STL** (every edge between exactly two triangles, all facing out – checked
  on the file as another program reads it), in the CBCT's DICOM patient coordinates (LPS) or an aligned
  scan's file coordinates, in a ZIP with a note.
- **Sleeve fit**: every kind of seat in the guide is listed – each implant sleeve and pin sleeve of the
  library, and each custom tube's bore (by its Ø) – with its own **offset in mm, on the diameter**: the
  seat is exported at its nominal Ø **+ the offset** (0.10 makes a Ø 5.80 seat Ø 5.90; a custom bore's
  offset is 0 at first). The same meaning is used everywhere, the calibration piece included. Offsets
  from −0.5 to +0.5 mm.
- The offset changes **only the exported mesh**: the guide is built again for the file with the seats
  widened or narrowed; the plan keeps the nominal sleeve.
- **Remembered in this browser**: the last offset of each sleeve, and **named sets** of offsets (one per
  printer and resin, say) – chosen, saved and deleted in the dialog. Nothing is uploaded.
- **Recorded**: the offsets are in the STL's file name (e.g. `…_surgical-guide_Guided-5.0+0.10_Pin-sleeve-2.0+0.05.stl`),
  in the note in the ZIP, in the plan (saved with the project) and in the planning report's *Surgical
  guide* page. The STL's header and the note carry the demonstration-only notice.

### Calibration piece (sleeve export dialog, Testing → Surgical guide, Implants → Implant library, or a tube's panel)

- A plate of seats with **the same geometry as the guide's** – the tube's height and wall, the bore through
  it, the tube's top as the sleeve's stop – one seat per offset, **from −0.10 to +0.20 mm in 0.05 steps**
  at first (range and step can be changed; up to 16 seats, 4 a row).
- Each offset raised beside its seat (3.2 mm digits standing 0.45 mm proud), the sleeve's name and a
  **TOP** arrow on the plate: lay the side marked TOP as a guide's top is laid.
- For an implant sleeve or a pin sleeve of the library, a seat of the guide, or a custom tube's bore (its
  Ø, the tube's outer Ø and height).
- A watertight STL with short instructions in a ZIP: **print it exactly as you print guides**, push the
  sleeve into each seat, and use the smallest offset whose seat takes it fully, straight and firmly.
- Built by the guide's own engine, so its seats are made exactly as the guide's are.

### Accuracy (measured by the tests on the exported files)

The guide is a distance field on a grid aligned with the passive model, built in an order that keeps the
rules by construction (tubes after every edit, then the passive model taken away, then the bores and
drill channels); its mesh is then **snapped exactly** onto the passive model, the bores and the drill
channels, so their accuracy does not depend on the grid. Fitting a cylinder to the surface points of
each seat in the STL file as read back:

| | Required | Measured |
|---|---|---|
| Seat / bore Ø (nominal + offset) | within 0.02 mm | within 0.000001 mm |
| Axis position | within 0.02 mm | within 0.000001 mm |
| Axis direction | within 0.1° | within 0.00001° |
| Fitting surface on the passive model | within 0.05 mm | on it (snapped exactly; checked within 0.05 mm) |
| Calibration piece seats (7 offsets) | within 0.02 mm | within 0.000001 mm |

## Planning report (Export → Planning report (PDF))

A PDF summary of the plan (for demonstration and teaching – every page carries the notice that it is not for clinical use),
A4 landscape, with the patient data and the scan in every header:

- **Overview**: the planning layout as it is on screen (axial, panoramic, cross-sections, tangential, 3D).
- **Implant list**: position, library range, system / model, size, length, diameters, abutment and inclination of
  every implant.
- **One page per implant**: its details (implant, measured length / diameters for library models, abutment, jaw,
  inclination, abutment axis, angles to its neighbours, distance to the nerves with a warning under 2 mm or a wider
  margin, the safety margin – clear, or what comes inside it (another implant's margin, a tooth root, a nerve) – while
  it is on) next to
  the three cross-sections, the axial and tangential slices, the 3D view and the panoramic, each enlarged while it
  is captured and cut around the implant.

- **Surgical guide** (when the plan has one): its type, what it sits on, offset and path of insertion,
  its design, and its last exports – file, coordinates and each sleeve's offset on the diameter.

Hidden implants are left out. There is no drill protocol or article numbers (the app has no sleeve / drill data).

## Waxup (② Plan → Waxup panel)

A tooth library set up on the patient's arch, shaped the way a dental CAD does it, so implants can be planned under
the future teeth.

- **Teeth**: click positions in the tooth chart – both arches seen from occlusal, as in the Implants panel (upper above,
  lower below; every tooth's click area as wide as its place on the arch and about 40 px across it,
  `src/ui/archChart.ts`) – the teeth are set up along the panoramic curve
  (each keeps its place along the library arch), at an occlusal plane found in the CBCT (between the ridges when the
  jaws are edentulous, where the teeth meet when they are not). *Upper arch* / *Lower arch* add 17–27 / 47–37. A second
  click selects a tooth, a third removes it (or Del). With one curve for both jaws the upper arch sits slightly outside
  the lower one; with a curve per jaw each jaw follows its own.
  The new teeth are set up in contact with each other (and with teeth already there): side by side along the curve,
  upright as in the library, each taking the room of its mesio-distal width.
- **Ideal position**: with a placed scan of the jaw (and, better, of the antagonist too) no curve is needed. *Auto
  position* puts the selected tooth – *All teeth*: every unpinned one – where it belongs; *Add missing teeth* finds the
  spaces in the scans and fills them; teeth added in the chart go there by themselves (*New teeth go to their ideal
  position*). How it is found: a plane is laid on the crowns (the occlusal plane), the library's arch is fitted through
  them and then follows them, the crowns are told apart by their widths and the narrow places between them, and each
  missing tooth gets the room between its neighbours (`src/waxup/archScan.ts`). The tooth is sized to that room, set on
  the line of the crowns, level with its neighbours, then closed onto the antagonist: tilted and shifted a little until
  it touches in as many places as possible without reaching into it (`src/waxup/idealPose.ts`). At the end of the row
  the arch goes on like the other side's; without an antagonist scan the height follows the neighbours. The status
  line says what the tooth was set by. Checked by taking teeth out of a real pair of scans and putting them back: half
  of the single teeth land within 0.2 mm along the arch and 0.4 mm across it and in height, nine in ten within 1.6 mm;
  several teeth missing side by side and the last tooth of a row are less exact. It is a starting point to look over,
  not a finished design. The scans are read once (about a second) and again when one is moved or changed.
- **Moving a tooth** (Simple and Chain): a drag slides it in the plane of its own axes that faces you, never towards
  or away from you. The selected tooth shows handles: an arrow moves it in that direction only, the round knob turns
  it, the square one sizes it. While it is dragged the distance is shown (*0.8 mm mesial · 0.3 mm buccal*), a target
  marks the ideal position, and the tooth snaps to it and to its neighbours' contacts (hold **Alt**, or switch
  *Snap to the ideal position and contacts* off, to move freely). **Arrow keys** move it 0.1 mm (Shift: 0.5 mm) in the
  tooth direction nearest to the arrow in the view last used, Ctrl + ←/→ turns and Ctrl + ↑/↓ sizes it; the panel has
  the same steps as buttons (mesial, distal, buccal, lingual, occlusal, gingival). In the Chain tab the neighbours follow
  all of these as they follow a drag.
- The panel's tooth placement window has three tabs, laid out like the tooth placement step of a dental CAD. In
  every tab (3D view, slices, panoramic): **Ctrl**+drag = rotate (3D: the grabbed point follows the mouse around the
  tooth centre; slices: around the view axis), **Shift**+drag = scale, **Ctrl+Shift**+drag = scale in the drag direction.
  - **Simple**: *Move* / *Rotate* / *Scale* choose what a plain drag does; the options limit a change to the
    mesial-distal, buccal-lingual or occlusal direction of the tooth (or the first two); *Move all simultaneously*
    changes all teeth of the jaw together (teeth added later follow).
  - **Advanced**: *Axis scaling* – drag a coloured handle (red along the arch, green buccal / lingual, blue height) to
    scale the tooth along that axis; *Cusps* – the cusps (molars four, premolars two, canines the tip) and incisal edges
    are blue dots: drag one to move that part, Shift to scale, Ctrl to rotate; *Freeform* (3D view) – drag to add
    material, Ctrl to remove, Shift to smooth. *Anterior symmetry* mirrors every change to the other side (13 ↔ 23);
    *1-to-1 mirroring* makes the tooth on the other side the exact mirror image of the one changed.
    *Antagonist*: with *Cut* on for a jaw, a tooth that is moved, rotated or scaled is cut where it reaches into the
    opposing jaw – the visible, placed scans of that jaw (by their kind, or lying on the far side of the occlusal plane)
    and its visible waxup teeth – keeping the set distance; *Apply to all* cuts every tooth of the jaw at once. The
    cut follows the antagonist's surface along the vertical. *Adapt* (instead of *Cut*) also changes the shape for
    contacts: the occlusal surface where the tooth comes closest to the antagonist (within 1.5 mm) is drawn onto it in
    smooth contact areas, the rest of the tooth stays. *Abrasion*: for the front (13–23, 33–43) or the back
    teeth, the slider wears the cusps and incisal edges flat or makes them more pointed (the library shape in the
    middle); teeth added later get the same abrasion, and it is saved with the project.
  - **Chain**: the teeth of a row of neighbouring positions form a chain, shown in 3D as a tube through their contacts
    (the ends of each crown on its mesio-distal axis, at one height for the jaw – so the tube of a set-up arch is
    level and follows the curve) with a disc at each end and a green control point beside every tooth and disc. *Chain*: a dragged tooth carries
    the chain along, fading out towards pinned teeth (a rotation also towards the ends); *Single*: only the dragged
    tooth changes and its neighbours slide along the tube to stay in contact; *Tube*: the teeth slide along the fixed
    arch (red extensions). Click a control point to pin it (red) – pinned teeth and ends stay; drag a disc to move that
    end of the chain (the other end stays, the teeth in between are spread). *Teeth scalable*: stretched or squeezed
    chains scale their teeth; *Keep in contact*: neighbours stay in contact (switching it on again closes the
    contacts); *Limit rotation to buccal / lingual tilt*; *Symmetry*; *Reset* (unpinned teeth, all teeth, or shapes too).
- The waxup is worked on mainly in the **3D view**: opening the Waxup panel enlarges it (⤢ or M shows all views;
  leaving the panel restores the layout). In the 3D view a tooth can be grabbed from any panel (the Waxup panel then
  opens with it) – a drag on empty space still rotates the view, and an implant under the cursor comes first. In the
  slices the teeth react while the Waxup panel is open; their outlines stay in every slice. Undo / redo, projects and *Export ▾ → STL* (one file per jaw, DICOM patient
  coordinates) include the waxup.
- **Tooth library**: `public/library/teeth-bodyparts3d.json`, 32 crowns made from the teeth of
  [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), © The Database Center for Life Science, licensed
  under [CC BY-SA 2.1 Japan](https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en). Changes: each tooth cut across
  its long axis at the average crown height and the cut closed (crowns only, no roots); the wisdom teeth (not in
  BodyParts3D) derived from the second molars; simplified to ~0.35 mm edges, FDI numbers and cusp tips added
  (`scripts/make-bodyparts3d-crowns.py`, then `scripts/make-tooth-library.py`). The tooth library is shared under the
  same licence (CC BY-SA 2.1 JP) – see [`public/library/LICENSE-BodyParts3D.txt`](public/library/LICENSE-BodyParts3D.txt);
  waxups made with it, e.g. exported tooth STL files, are adaptations of it too (the STL header and the export ZIP
  carry the credit and the licence). The credit is shown in the Waxup panel. The licence covers the tooth library
  only, not the rest of the app.

## Intraoral scans

The Scans panel offers three ways: **Scan with teeth** (below), the [**Dual scan**](#dual-scan-protocol) and
[**Align without teeth**](#align-without-teeth-gingiva-and-denture).

**Intraoral scans** (Scans panel → *Scan with teeth* → *Import…*, or drop the file on the viewer) imports upper/lower jaw scans,
antagonists and wax-ups as STL (binary/ASCII), PLY (binary/ASCII, with vertex colours, e.g. TRIOS exports) or OBJ.
The type is guessed from the file name (upper / lower / wax-up …) and can be changed. Each scan is then placed:

- **Original position** – the file is already in this CBCT's coordinates (DICOM patient coordinates, e.g. an STL
  exported from Quick DICOM Planning or another planning software).
- **Copy the alignment of** an already aligned scan – scans from the same scanner session (upper, lower, bite) share
  one coordinate system and a wax-up usually keeps the coordinates of its jaw scan, so e.g. the lower jaw scan and
  the upper wax-up copy the alignment of the upper jaw scan.
- **Align automatically** (preselected) – finds which jaw the scan shows and where its teeth are in the CBCT, without
  any clicks and however the scanner turned the file. The result is shown before it is kept: the teeth that match are
  numbered on both sides (green; orange = a weaker match, e.g. at metal), the scan is coloured by its distance to the
  CBCT; *Accept* places it, and sets its type if the teeth say otherwise than the file's name.
  - It goes by the segmented teeth if there are any (the automatic segmentation), else by a segment named like the jaw
    or its teeth (*Maxilla*, *Lower teeth* …), else by the grey values around the bite – **no segmentation is needed**.
  - How: the crowns of the scan (what stands out of the gum) are tried everywhere on the crowns of both jaws, turned all
    round; the best places are pulled in on the surface and compared by how much of the crowns then lies on the CBCT's
    teeth – the wrong jaw, or an arch shifted by a tooth, fits visibly worse. Last, the scan is fine-tuned on the edges
    of the enamel in the CBCT's own grey values, so the result does not depend on the segmentation or a threshold.
  - If no place fits clearly better than the others, it says **Not sure** and offers to set points instead. Expect that
    for a section of one to three teeth, and for a jaw (nearly) without teeth.
  - Measured on a made-up patient (`tests/unit/autoAlign.test.ts`: a blurred, noisy CBCT without segments): every crown
    of a full arch within 0.15 mm of its true place, of a section of eight teeth within 0.25 mm. A real CBCT with metal
    or movement is less exact. **Always check the fit**: the scan's outlines in the slices show it.
  - It takes about 15 seconds on an ordinary processor, up to a minute for a small section (it runs beside the page).
- **Align by hand** in a two-pane workspace (scan | CBCT). The CBCT side is the surface you choose: any segment
  (e.g. *Maxilla*) or the *3D render at the current threshold* (inside the crop box); closed hollow spaces are filled
  so only the outer surface is matched. **By default it is the scan's own jaw's teeth** from the automatic
  segmentation (*Upper teeth* for an upper jaw scan, *Lower teeth* for a lower one – the jaw is read from the type, or
  from the file name for wax-ups and antagonists, e.g. `Waxup_lower.stl`); without them, a segment named like the jaw,
  else the 3D render.
  - **Points** (like Blue Sky Plan, RealGuide, exoplan): click a point on the scan, then the same point on the CBCT;
    at least 3 pairs. The fit is refined on the surface around the points (or on the painted areas).
  - **Surfaces** (like coDiagnostiX): paint the areas of the scan that are visible in the CBCT (tooth surfaces, not
    gingiva or metal artefacts) and press *Match* – the position is searched automatically (rotations around the
    occlusal axis and heights, then ICP). For partial arches, or if the match is reported as uncertain, switch to
    *Points* and click 1–2 matching points as a guide.
  - The result is shown on the CBCT surface coloured by distance (green < 0.3 mm …) with the share of the matched
    area within 0.5 mm; *Accept* keeps it.

Placed scans are drawn in the 3D view (composited with the volume and implants) and as outlines in every slice, the
cross-sections, the tangential view and the panoramic; colour, opacity, scan colours, visibility and outlines can be
changed per scan. They are saved in projects, follow *Apply rotate + crop*, and can be exported with *Export STL*
(aligned, in DICOM coordinates).

### Dual scan protocol

For a denture-based plan (e.g. an edentulous jaw with a radiographic guide), the denture is scanned twice: **alone**,
and **in the patient's mouth** with the patient. Both scans show the denture's radiopaque markers (e.g. gutta-percha
dots). Open the patient's CBCT, then Scans panel → *Dual scan* → *Denture CBCT…* (DICOM files, a ZIP or a folder; the
open case stays as it is):

- **Markers** – small, compact, very bright blobs (0.15–60 mm³, under 7 mm across) are found in both scans and matched
  by the distances between them, which do not change when the denture moves. Extra blobs in the patient's scan
  (metal, artefacts) and markers hidden there are tolerated; at least 3 must match, 5 or more spread around the arch
  give a reliable placement. The dialog shows how many matched and the fit (mm); the threshold for the markers can be
  changed under *Markers* if they are not found.
- **One window** – markers and their previews on the left, the **3D denture** in the middle and the editing tools
  (below) on the right. The acrylic is segmented from the denture-only scan (air and acrylic are the only materials
  there); the threshold is set automatically and the 3D denture **follows the slider live** (a quick preview while
  it moves, full detail when it is let go). Only the largest object is kept (no scanning supports or loose bits),
  inner hollows are filled. Edits made so far are applied again to the new segmentation.
- *Place in the patient's CBCT* adds it as a scan of type *Denture*, placed by the markers – shown in 3D
  and as outlines in every slice, saved with the project and exported with *Export STL* like any scan (and it can be
  refined with *Align…* if needed).

### Align without teeth: gingiva and denture

> An **alternative to the dual scan protocol for quick planning**. The **accuracy is not guaranteed**: check the result in
> the slices, and do not make a surgical guide from it. **For now only for a fully edentulous upper jaw.**

Scans panel → *Align without teeth* → *Open…* opens the tool in the panel; *‹ Scans* goes back.

In a CBCT taken with the mouth open or with cotton rolls, the palate is easy to see but can hardly be segmented. What it
does have is a sharp edge where the gum meets air, and that is what the scan of the gingiva is laid on:

1. *Add scan files…* (or drop them on the viewer): the scan of the gingiva, the denture (scanned all round, its inside too),
   the lower jaw and the bite scans. Each gets its place in the list from its file name (`UpperJawScan`,
   `UpperJawDentureScan`, `LowerJawScan`, `BiteScan` …); change it when the guess is wrong.
2. *Align*:
   - the **gingiva** is searched on the gum–air edge beneath the maxilla, from any starting position, then fine-tuned on the
     grey values. Where the lip or the cheek touches the gum there is no edge, and those parts take no part;
   - the **denture** is laid on the gingiva by its fitting surface (the intaglio);
   - the scans ticked under **Follow it** (the lower jaw, the bites) take the denture's position. They must come from the
     same scanner session as the denture.
3. The result says how much of each scan lies within 0.5 mm, and *Check in the slices* shows the outlines through the
   palate. A place that fits only loosely is said so; where nothing fits, nothing is moved.

*Adjust by hand* moves everything together in steps of 0.25 mm and 0.5°, and *Fine-tune on the CBCT* fits the gingiva again
from where it is – also after placing it roughly with matching points (Scans → *Align…*). *Keep the gingiva where it is*
places only the denture and what follows it. The alignment is one undo step and is saved in the project.

**No scan of the gingiva?** The denture is enough: with *Gingiva* on *Not scanned* its fitting surface (the intaglio) is laid
straight on the gum–air edge in the CBCT, and the lower jaw and bites follow it as before. Which side of the denture is the
fitting surface is found automatically; its inside has to be scanned. This is as exact as the denture fits today – with a
loose denture, or gums that have changed since it was made, a scan of the gingiva is the better guide.

It is an estimate for planning, **not for a surgical guide**: gums give way, a denture settles in the bite, and the edge of
the gum in a CBCT is only as sharp as its voxels. It needs air against the palate and the ridge.

### Mesh editor

The 3D view with clean-up tools – in the dual scan window, and for any scan (Scans panel → *Edit mesh…*):

- **Select** (Esc) – **double-click** the part to keep, then *Remove the islands* (loose pieces are shown in orange);
  or *Delete the selected part* (also Delete / Backspace), or *Keep the largest part*.
- **Lasso** (T) – draw around what to cut away: through the whole mesh, or with *only what is visible* just the
  surface seen from where you look.
- **Cut brush** (B) – brush over what to cut away.
- **Smooth brush** (S) – brush over an area to smooth just there (it keeps its size); the rest stays as it is.
- Brush size: the slider or `[` / `]`; smooth brush **strength**: its slider (5–100 %) or `{` / `}`. With a tool on, right-drag rotates and the wheel zooms.
- **Holes** – their edges are drawn in orange; *Close the holes* fills them (watertight, facing the same way as the
  surface around them).
- *Undo* / *Redo* (Ctrl+Z / Ctrl+Y) inside the editor; leaving with changes asks once more. An applied edit of a
  scan is one step of the app's undo.

## Timeline: several CBCTs of one patient

Follow a patient over time – e.g. how a cyst changes from T0 to 6 months, 1 year and 2 years later. **Timeline panel →
*Add a CBCT…*** (or **Open → *Add a CBCT of this patient…***, or drop it on the panel) adds as many as you like, from
a folder, DICOM files, a ZIP or a saved project. Files that hold several study dates offer all of them at once. The
CBCT opened first stays the one the plan is made on.

- **Which jaw should match?** The mouth is never open by the same amount twice, so only one jaw can match everywhere:
  choose **Maxilla to maxilla** or **Mandible to mandible** (or *Align by hand*). A warning shows when the name or the
  date of birth differ from the open CBCT (another patient ID alone does not count: each machine numbers its own
  way), or when it is the same scan again.
- **Automatic alignment** – finds the chosen jaw of the open CBCT in the new one, however the head was held, with
  another field of view, and without any segmentation (with the automatic segmentation it goes by that jaw's bone and
  teeth; without it by everything on the jaw's side of the *bite* line, which can be dragged if it is not between the
  teeth). What changed – a cyst, a new filling – is left out of the fit. It takes a few seconds, beside the page.
- **Two different machines** are fine. Nothing is taken from the scanners' grey scales (few CBCTs are in Hounsfield
  units): soft tissue and bone are told apart in each scan by the picture itself – the fullest grey value above the
  air, and the grey value where the picture is steepest. What would mislead is left out: **metal** (crowns, implants,
  fillings – the pile at the very top of a scan's scale) with what lies right next to it, and where a scan **holds no
  picture** – some machines fill what lies outside the reconstructed field with noise, or write a blank first slice.
- **Check it** on three slices with both scans over each other: the open one warm, the new one cool, grey where they
  agree. The other jaw usually does not match – that is the mouth's opening. Two scans of one machine reach 80 % and
  more of the jaw's bone surface within 0.5 mm, two machines about 60 %; below 55 % (or with a median distance over
  0.45 mm) it says it is **not sure**. When a scan shows too little of the chosen jaw – a small field of view often
  shows one jaw only – it says so and leaves the new CBCT where it was.
- **By hand**: drag to move, Shift+drag (or *Turn*) to turn around the crosshair, arrow keys for 0.1 mm (Shift 1 mm).
  *Fine-tune* starts from there and brings it exactly onto the maxilla or the mandible. Undo with Ctrl+Z.
- **[ and ]** switch to the CBCT before / after at exactly the same place, in every view (slices, panoramic,
  cross-sections, 3D) and while you scroll; the bar above the views does the same with a click. The grey values are
  brought to the open CBCT's scale, so the same window shows the same tissue alike.
- **Transparency: two CBCTs at once.** *Transparency* in the bar above the views (or in the panel) lays the shown CBCT
  over another one, in every view – slices, panoramic, cross-sections, 3D. The slider sets how transparent it is: 0 % =
  only T1, 100 % = only T0, in between both (double-click it for half and half). *Over* chooses the CBCT underneath
  (the first one, unless you pick another), `[` and `]` the one on top. The view's name says which (*T1 over T0*), and
  the grey value under the pointer is given for both.
- The time points are sorted by study date and called T0, T1, T2 … with the time since the first; they can be renamed,
  moved, aligned again and removed (undo brings them back).
- **Rulers** belong to the CBCT they were made on and are listed per time point in the panel, to compare e.g. a
  cyst's diameter.
- **A ruler from one CBCT to another** – e.g. from the edge of a cyst at T0 to its edge at T1: click the first point on
  T0, switch to T1 (`]`, or a click on it in the bar; the ruler waits), click the second point. It is named *T0 – T1*
  and shows on both. With *Transparency* on, both CBCTs are there already: a ruler drawn then is *T0 – T1* too.
- Implants, nerves and scans are shown on every CBCT. Segments belong to the open one – the
  segmentation and nerve tools switch back to it, and the report shows it.
- Nothing is resampled: each CBCT keeps its own voxels. They are saved in the project (which grows accordingly), and
  *Apply rotate + crop* takes them along.
- Measured on made-up follow-ups with known positions (`tests/unit/cbctAlign.test.ts`; another head position, the mouth
  further open, another grey scale, a growing cyst): within 0.25 mm – and within 0.3 mm on one written as another
  machine would (a scale that is not Hounsfield and ends where metal begins, crowns with streaks, noise outside the
  reconstructed field), whichever of the two is the open one. Real follow-ups with metal or movement can be less exact
  – **always check the fit** before comparing sizes.
- Try it with the demo: *Timeline → Demo follow-ups → Add two* (a cyst in the lower jaw that grows).

## Export DICOM

**Export ▾ → DICOM series (ZIP)** writes the CBCT volume as it is in the app – also after *Apply rotate + crop* –
as a DICOM series: one CT image per slice (explicit VR little endian, 16-bit signed, uncompressed), in a ZIP named
after the patient. The images are placed in the **original patient coordinates** (ImagePositionPatient /
ImageOrientationPatient), so the series lines up with the original scan and with STL files exported in DICOM
coordinates. Patient, study and frame of reference are kept; the series (*… (Quick DICOM Planning)*, number 900) and
every image get new UIDs. Planning objects (implants, segments, nerves) are not part of it – use *Export STL* or the
project for those.

**With several CBCTs in the timeline** the same menu entry – or **Timeline → Export aligned DICOM…** – writes each of
them **in the open CBCT's coordinates, as aligned**: tick the ones you want; the ZIP holds a folder of DICOM files per
CBCT (`T0_20240310`, `T1_20240915` …). Two ways:

- **Same slices for all** (default) – every CBCT is sampled on the open one's axes and voxel size over the same box, so
  slice 100 shows the same place in each and they match in any software. The open CBCT's own voxels are copied
  unchanged; the others are interpolated once. *Area*: everything the CBCTs show (air is written where one of them
  shows nothing), or only what the open CBCT shows (smaller files).
- **Original voxels** – nothing is resampled; only the position and direction in the files are new. The slices of a
  follow-up then lie at an angle, which the other software has to support (3D Slicer does).

All of them carry the same frame of reference; each keeps its date, its study and its own grey values. When the scans
are filed under different names, patient IDs or dates of birth, a box lets you file them all under the open CBCT's patient – otherwise
other software lists them as different patients.

## Export STL

**Export ▾ → STL** (top bar) writes binary STL files in millimetres in the **original DICOM patient coordinates**
(LPS, as in ImagePositionPatient; the header carries `SPACE=LPS` for 3D Slicer), so the models line up with the CBCT
in other software and with each other. The mapping is recorded when the series is loaded (axis reordering, flips,
downsampling), follows *Apply rotate + crop* and is saved in projects. Series without position information (and the
demo phantom) export in the scan's own coordinates instead.

- **3D render** – the surface at the current 3D threshold range, limited to the crop box when one is set
- **Segments** – each segment's bone surface (follows the CT values at the segment's threshold, closed against
  neighbouring segments and cuts)
- **Implants** (truncated cones with their real platform/apex diameters and length, or a library model's mesh) and
  **abutments** (the MUA's collar + angled head, or a library abutment's mesh)
- **Nerve canals** – tubes along the traced centre line with the canal diameter

Options: detail of bone surfaces – **High** (default: sampled at the full CT resolution, even when the segmentation
label grid is downsampled for large scans), Medium (~4× smaller files) or Low (~9×); *Smooth surfaces* (Taubin
smoothing, removes the voxel staircase without shrinking the model); *Solid models* (fills closed hollow spaces
inside the bone for smaller printable models); one STL per object in a ZIP or everything in a single STL. Surfaces
are extracted with marching tetrahedra into a shared-vertex mesh, so they are closed, manifold and consistently
oriented.

## Windows app (Quick DICOM Planning for Windows)

The same app as a program of its own. On Windows the website offers it – **Get the Windows app** on the start screen,
**Settings → Desktop → Windows app**, and first in the install instructions – with a button that downloads the latest
installer straight away (looked up on GitHub when offered; the release page when GitHub cannot be reached). Windows
visitors are also told once, at their first start (a note at the bottom left: *Get the Windows app* / *Not now*), and
every automatic segmentation that runs in the browser on the CPU or the built-in Intel graphics shows a reminder that
the Windows app uses the laptop's NVIDIA / AMD card by itself. Or
[download the installer](https://github.com/amsaleh1998-spec/quick-dicom-planning/releases/latest)
(`Quick-DICOM-Planning-Setup-<version>.exe`) and run it – for the current user, no admin rights, into
`%LOCALAPPDATA%\Programs\QuickDICOMPlanning` (another folder can be chosen). Start menu and desktop shortcuts, and `.qdp` projects open in it with a double-click.

- **Works offline, from the start.** Everything is installed with it – the app, every part the web version loads on
  demand (waxup, scan alignment, mesh editor, PDF report, image codecs) and the two AI segmentation models with their runtime.
  It never downloads anything to start or to work: no browser, no offline download, no service worker.
- **On the fast graphics card, by itself.** Windows chooses the graphics card per program; this is its own program
  (`QuickDICOMPlanning.exe`), so it gets the NVIDIA / AMD card without touching Edge or Chrome. It sets itself to
  *High performance* in Windows' graphics settings (Settings → System → Display → Graphics) before it draws anything –
  the installer does too – and asks Chromium for the high-performance card as well, for the 3D view and for the AI
  (WebGPU). A choice made there later by the user is kept, also through updates. ⚙ Settings → *Windows app* names the
  graphics card it is using (with what to do when it is the Intel one on a computer that has another).
- **New versions: told, never forced.** When it starts (and every 12 hours while it stays open) it asks GitHub whether
  a newer version is published – one small request, nothing else is sent. A newer one is announced in a note in the
  corner (version, date): **Download** opens the installer in the browser, *What's new* its release page, **Later**
  hides the note until the next version. Settings keeps a dot and a *Download the new version* button meanwhile. The
  user installs it when it suits them, over the version they have – settings, implant libraries, Recent and projects
  are kept. *Check now* looks at once; the box *Look for new versions when the app starts* switches the look-up off
  (then it only looks when asked). Without a connection it says so and carries on.
- **Double-click a DICOM file, the whole CBCT opens.** ⚙ Settings → *Windows app* → *Double-clicking a DICOM file
  opens the whole scan here* registers the program for `.dcm`, `.dicom`, `.dic` and `.ima` files (this Windows user
  only, no admin rights). When Windows already opens `.dcm` files with another program, its own *How do you want to
  open this file?* window appears: choose **Quick DICOM Planning** and tick *Always use this app* (Settings says which
  program Windows uses meanwhile, with *Choose in Windows…* to ask again). From then on, a double-click on any file of
  a scan reads every file of its folder (other files – text, images, PDFs – left out) and opens the whole scan, into the
  running program if it is open (in a new tab when a scan is open there); several patients in the folder are offered to
  choose from. It is listed under **Recent** by its folder (a double-clicked project by its file), to open again from
  there – also after the program was closed. Nothing is copied or
  packed – the program reads the folder itself, so the web version's helper below is not needed. Switching it off, or
  uninstalling, removes the registration (another program's is never touched).
- **Several scans and projects at once, in tabs.** *Open ▾ → New tab* (Ctrl+T) opens another tab with the start
  screen; a scan or project double-clicked in Explorer opens in a tab of its own when the shown tab already has a scan
  (into the shown tab when it has none). The tab bar appears once there are two tabs: the patient's name on each, a
  dot on a tab with changes not saved, **+** for a new tab, × (or a middle click, or Ctrl+W) closes one – asking
  first when it has changes. Switching is instant: every tab keeps its scan, plan and views (Ctrl+Tab /
  Ctrl+Shift+Tab, Ctrl+PgDn / PgUp, Ctrl+1 … 9). Each tab is a page of its own – a large scan in each takes the
  memory of each. Closing the window asks in every tab that has changes (Cancel keeps all tabs open).
- **Saving and closing as in the web version.** A project opened from its file (a double-click, or *Open*) is saved
  to that same file again with **Save** (Ctrl+S) – *Save as…* asks where, in Windows' own save window. Closing the
  window with changes not saved asks first (**Save** / *Don't save* / *Cancel*); *Save* saves, then closes. Implant
  libraries import as on the website and stay imported.
- **Unsigned:** the first time, Windows SmartScreen may show *Windows protected your PC* – *More info → Run anyway*.
- The SpaceMouse connects without the browser's device question; links open in the browser.
- **How it is made** (`desktop/`): Electron runs the built app from inside the program at `app://quickdicom`
  (`desktop/main.cjs`), with the headers the web version's service worker adds (cross-origin isolation: several
  threads for the AI and the panoramic); each tab is a page of its own in the window, under the tab bar
  (`desktop/tabs.html`). `desktop/preload.cjs` gives the page its version, the update look-up, opening a
  download in the browser and the files Windows hands over; `src/desktop.ts` and `src/ui/desktopUi.ts` are the app's
  side. `.github/workflows/windows-app.yml` builds the installer on Windows (and the Mac app below) after every successful
  deploy of the site (the same, tested app), tests the packaged program, installs it silently with the real installer, starts and checks the
  installed program and uninstalls it again, and publishes it as a release `v0.1.<run>` with the changes
  since the last one; a deploy that changes neither the app nor the program publishes nothing. Locally:

  ```bash
  npm run build && cd desktop && npm ci && npm start          # run it (any system)
  npm run dist                                                # the Windows installer, in desktop/release (on Windows)
  ```

  Its tests (`desktop/tests/`, Playwright driving the real program): `npx playwright test -c desktop/playwright.config.ts`
  after `npm run stage` in `desktop/` (on Linux without a screen: `xvfb-run -a` in front); `desktop/tests/smoke.mjs`
  starts a packaged program as a user would and checks its window, the app inside it and (Windows) its graphics
  setting and the DICOM double-click: switched on in Settings, a made-up scan's file opened the way Explorer opens it
  must open the whole scan in the running program – the Windows build runs both before it publishes, and checks that
  the uninstaller removes the registration.

## Mac app (Quick DICOM Planning for Mac)

The same program for macOS 13 or later, published in the same release as the Windows one. On a Mac the website offers
it – **Get the Mac app** on the start screen, **Settings → Desktop → Mac app**, first in the install instructions, and
once in a note at the first start – with two downloads:

- **Apple silicon** (M1 and later): `Quick-DICOM-Planning-<version>-mac-arm64.dmg`
- **Intel**: `Quick-DICOM-Planning-<version>-mac-x64.dmg`

Which one: Apple menu → *About This Mac* – *Chip: Apple M…* or *Processor: Intel*. Open the disk image and drag
**Quick DICOM Planning** onto **Applications**.

- **The first start of each version:** the app is not signed with a paid Apple certificate, so macOS says that it
  *could not verify* it. Click **Done**, then Apple menu → *System Settings → Privacy & Security*, scroll down, **Open Anyway**.
- **Works like the Windows app** (above): offline from the start with both AI models inside, tabs (⌘T, ⌘W, Ctrl+Tab,
  ⌘1 … 9), Save writes to the same file, closing or quitting (⌘Q) asks when changes are not saved, implant libraries
  stay imported. New versions are announced, never forced: *Download* fetches the disk image for this Mac's processor;
  drag it onto Applications again (*Replace*).
- **Double-click a DICOM file, the whole CBCT opens.** ⚙ Settings → *Mac app* → *Double-clicking a DICOM file opens the
  whole scan here* makes it macOS' app for `.dcm`, `.dicom` and `.dic` files (and `.ima` where macOS does not take it for
  audio); on a Mac without another DICOM app it is on from the start. Switched off, the app that opened them before does
  again (or TextEdit, when there was none). macOS 26 and later ask in a window of their own before they change it: click
  *Use “Quick DICOM Planning”* – Settings says so and follows the answer. macOS may ask once per place (Documents, Desktop …) to
  allow the folder. `.qdp` projects open in it from the start.
- **How it is made:** `desktop/mac.cjs` holds what only a Mac needs (menu bar, files from Finder, file types, the offer to
  move into Applications). The workflow builds both disk images on an Intel Mac and tests each on a Mac with its
  processor: the program's tests, then copied from the disk image into Applications, started, and a made-up scan and a
  project opened the way Finder does. Windows and Mac are published together, once all have passed (when GitHub has no
  Apple silicon Mac free, that one test is left out and the workflow says so). Locally, on a Mac: `npm run dist:mac` in
  `desktop/`.

## Open DICOM files by double-clicking (Windows)

*(For the web version installed from the browser. The Windows app does this by itself – see above.)*

The app can be installed from Chrome or Microsoft Edge and then registered for `.dcm`, `.dicom`, `.dic` and `.ima` files –
and for `.qdp` projects (a project is one file, so it opens directly, without a scans folder or the helper):

1. Open the app in Chrome or Edge and click **Install app** in ⚙ Settings (or the install icon in the address bar /
   ⋯ → *Apps* → *Install this site as an app*). The installed app is called **QDP**, and its window title is
   *QDP – DOE, Jane · 12.03.2025* – what the taskbar shows, so several open scans are easy to tell apart. (Chrome and
   Edge show an installed app's window title only when it begins with the app's name; otherwise just the name.) (Apps installed before the rename may ask once to
   accept the new name; the helpers below find the app under either name.)
2. Double-click a `.dcm` file in Explorer. The first time, Windows asks which app to use: choose
   **QDP** and tick *Always*. The browser may also ask once to allow the app to open these files.
3. **One-time setup:** the first time, the app asks you to choose the folder where your scans are saved
   (e.g. `D:\CBCT` – the higher up, the better). The app remembers it. From then on, double-clicking any scan inside
   that folder loads the whole series straight away – no question, no folder window. (A web app is never handed the
   other files of a folder by itself; the remembered folder access is what makes this possible.) If Chrome/Edge
   later asks again, choose **Allow on every visit**. Selecting several files in Explorer and pressing Enter opens
   exactly those files.

**Never be asked (Windows helper).** Browsers only ever hand a web app the one file that was double-clicked, so
the steps above need the scans folder once. To skip even that, download
[`Install-QuickDICOM-Helper.cmd`](public/windows/Install-QuickDICOM-Helper.cmd) (also linked in the app: ⚙ Settings → *Install app*
dialog, or *Never ask again…* on the launch banner) and run it once. It installs for the current Windows user only
(no admin rights, files in `%LOCALAPPDATA%\QuickDICOMPlanning`), registers *Quick DICOM Planning (whole series)* for
`.dcm/.dicom/.dic/.ima`, and opens the *Open with* dialog: choose it and tick *Always*. On a double-click it packs
all files of that folder into one uncompressed bundle (a ZIP named `.dcm` in `%USERPROFILE%\QuickDICOMPlanning\bundles`,
cleaned up after 12 h) and starts the installed app with it, so the whole series opens with no prompt. (Chrome and Edge
do not let web apps read files under AppData / the temp folder or in hidden dot-folders of the user folder, so the
bundle must live in a plain folder; the Mac helper uses `~/QuickDICOMPlanning/bundles`.) If the app is installed in both
Chrome and Edge, the helper opens the Edge copy. It finds the app through the browser's file-type registration or,
when the browser has not registered it (yet), through the app's Start menu / desktop shortcut. `uninstall.cmd` in the same folder removes it. The app also opens any ZIP of DICOM files (drag & drop or *Open files*).

**macOS.** Install the app from Chrome or Edge the same way; in Finder select a `.dcm` file → *File → Get Info* →
*Open with: Quick DICOM Planning* → *Change All…*. To skip the folder question there too, run the Mac helper once in
Terminal (also shown in the app under ⚙ Settings → *Install app* / *Mac helper*):

```bash
curl -fsSL https://quickdicom.app/mac/install-helper.sh | bash
```

It builds *Quick DICOM Planning (whole series)* in `~/Applications` (an AppleScript droplet, current user only, no
password), registers it for `.dcm/.dicom/.dic/.ima` and tries to make it the default (otherwise: Get Info → Open
with → Change All…). A double-click packs the file's folder with `zip -0` into the temp folder and opens the installed
web app with it. macOS may ask once per protected location (Documents, Desktop, Dropbox …) to allow folder access.
Log: `~/Library/Application Support/QuickDICOMPlanning/log.txt`; remove with `uninstall.sh` in the same folder.

Files without an extension cannot be associated in Windows; open their folder with *Open folder* or drag & drop.
The installed app also works offline.

**Service worker** (`public/sw.js`): the build's own files (`assets/name-HASH.js` …, whose names change with their
content) are served from the browser's cache, so the app starts without waiting for the network; the page itself
(HTML, `build.json`, the web manifest) is asked for first, so a new version shows at once (the kept copy when offline);
other files (icons, the tooth library, the AI runtime) come from the cache and are refreshed in the background. Every
build writes `build.json` (its version and files) and stamps the version into `sw.js`, so each deploy installs a new
service worker, which deletes the files of earlier builds from its cache. The AI models keep their own caches and are not
stored a second time. The worker also adds the cross-origin isolation headers (shared memory for the AI and the
panoramic workers).

**Offline use** (⚙ Settings → *Download everything for offline use*): parts of the app load when first used (the
waxup's editing, scan alignment, the mesh editor, the dual scan, the PDF report, the image codecs, the AI runtime
under `ort/` – about 31 MB in all, most of it the AI runtime). The button, with the total size on it, fetches every
file of the build into the service worker's cache, with a progress bar, and asks the browser to keep the site's
storage. Afterwards Settings says *Available offline* with the version and its date. The list of files is
`build.json`, written at build time. When a new version has been deployed, Settings says the offline copy is out of
date and offers *Update the offline copy*; a dot on the Settings button and a note in the status bar point to it. The
two AI segmentation models (about 62 MB each) are a separate tick box with their size, not part of the default download; they go
into the models' own caches, the ones *Automatic segmentation* uses (`src/ai/modelCache.ts`).

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static build in dist/ (relative paths, can be hosted anywhere, e.g. GitHub Pages)
```

`node scripts/make-test-dicom.mjs <dir>` writes a small synthetic DICOM series for testing the loader.
`node scripts/make-dual-scan-test.mjs <dir>` writes a synthetic dual scan (a denture with 7 markers alone, and in a
"patient" moved by a known transform, with bone, a metal crown, marker-like artefacts and noise).
`python3 scripts/make-compressed-dicom.py <dir>` (python-gdcm, pydicom) turns it into compressed variants of every
supported transfer syntax; the lossless ones must load with identical voxels.

### Speed

`node scripts/measure-speed.mjs` (after `npm run build`) opens the demo in a headless Chromium at 1440 × 900 and
reports, in milliseconds: the longest freeze while the demo opens, the panoramic image at draft and full quality
(main-thread time and time until the image is there), frames per second and the longest frame gap while dragging a
curve point and the slab slider (and after letting go), the render time per view while scrolling slices, and frames
per second while changing window / level. `ISOLATED=1` serves the page cross-origin isolated, as the installed app is.

- **Panoramic**: the main thread computes only where every column of the image runs (a line down the curve's surface
  and the slab direction); background workers sample them (`src/panoWorker.ts`). The view keeps showing its last image
  until the next one is there – the newest geometry first – so a drag never waits for it. Cross-origin isolated (the
  installed app), one copy of the volume in shared memory is read by up to 4 workers; elsewhere one worker has a copy.
  Volumes over 256 MB are sampled on the main thread as before, rather than doubling their memory. The PDF report waits
  for every view's current image before capturing it.
- **Loading DICOM**: `node scripts/measure-loading.mjs` loads a folder with two uncompressed 512 × 512 × 300 series
  (only the larger opens) and reports the time and the browser's peak memory. Step 1 reads 8 files at a time and keeps
  of each only where its frames are (no bytes); step 2 reads the chosen series' pixels again – uncompressed frames as just
  their bytes, converted in one typed-array call; compressed files parsed once each (the last few are kept for
  multi-frame files) and decoded in the worker pool. The series' first file is read once more for the DICOM tags.
- **3D view**: `node scripts/measure-3d.mjs` reports frame times per rendering mode and while rotating; `OUT=<dir>`
  saves the images and `COMPARE=<dir>` compares them pixel by pixel with an earlier run. *Empty-space skipping*: the
  largest value of every brick of 8 texels a side is kept in a small texture; a ray entering a brick that cannot reach
  what it looks for (the lowest threshold anything visible is drawn from; in MIP the brightest value so far) steps over
  it with the same additions as stepping through – every sample lies exactly where it did, so the image is the same.
  Not inside a translucent segment just drawn, nor for surfaces when an automatic segment is visible (its surface does
  not depend on the values). *Resolution*: each frame's cost is estimated from the time until the next animation frame;
  a full-quality frame gets the pixels for about 200 ms (at least 150 000, at most `View3D.pixelBudget`), a draft
  frame a quarter of them. The half-float texture and the brick maxima are made in a background worker
  (`src/volumeTexture.ts`, `src/volumeTexWorker.ts`); the view says *Preparing the 3D view…* meanwhile.
- **Loaded when first used**: the waxup's editing and panel (when the Waxup panel is first opened, or a project with
  waxup teeth is opened – the teeth themselves, their saving and export always load), scan alignment and registration,
  the mesh editor, the dual scan, the implant library creator, the trackpad guide and the PDF report (with its PDF
  library) are separate files,
  fetched on first use (`src/ui/lazy.ts`): *Loading …* shows when it takes a moment, and when a part cannot be fetched
  (offline) the status bar says so – it is tried again on the next use. The page itself loads about 500 kB of scripts
  (174 kB compressed) instead of about 620 kB (214 kB). The toolbar logo is a 56 px image (84 px on 3× screens).
- **Change keys**: `node scripts/measure-keys.mjs` – the views compare keys of the implants, segments, scans and
  waxup each frame to see whether to redraw. They are made once per render pass and shared by all views (the implants'
  key was made 6 times a frame, the segments' 7): 0.12 → 0.05 ms per frame with 4 implants, a nerve and 14 teeth.
- **Demo**: made in up to 4 background workers, each a slab of slices (`src/phantom.ts`, `src/phantomWorker.ts`);
  each winds the noise generator forward to its first voxel, so the volume is voxel for voxel the same as made in one go.

### Tests

```bash
npm test           # unit tests (vitest, in node, about a second)
npm run test:e2e   # browser tests of the built app (Playwright, Chromium; run npm run build first)
npm run test:all   # type check, unit tests, build and browser tests – what CI runs
```

The first time, install the test browser: `npx playwright install chromium`.

- **Unit tests** (`tests/unit/`): DICOM loading (with and without preamble / extensions) and the patient coordinates
  of every voxel, coordinates kept through reorientation and crop, segment STL export (closed, outward-facing, right
  volume, at the right place in DICOM patient coordinates), implant solids, scan alignment (automatic, point pairs, ICP) and
  placement in original coordinates, implant / nerve distances, panoramic curves, STL / PLY / OBJ import, ZIP
  (projects), the automatic segmentation engine (tiling, axes, blending – with a stand-in for the network whose answer
  is known) and the undo history.
- **Browser tests** (`tests/e2e/`): opening a DICOM series, planning, segmenting, importing a scan, the export dialog,
  saving and reopening a project, undo / redo of every kind of change, Recent after drag & drop, keyboard, settings,
  the mobile version. Every test fails on a script error in the page.

The test files (a synthetic DICOM series with a made-up patient, an arch-shaped surface scan) are generated when the
tests run. `.github/workflows/test.yml` runs all tests on every branch and pull request; the deployment below runs
them too and publishes nothing when one fails (the Playwright report is kept as an artifact of the run).

### Public deployment (GitHub Pages)

`.github/workflows/deploy-pages.yml` checks (type check, unit and browser tests), builds the app and publishes it to
GitHub Pages on every push to `main` (or manually from the Actions tab) – only when every check passes. One-time setup: repository **Settings → Pages → Build and deployment → Source:
GitHub Actions**. The site is served at **https://quickdicom.app/** (`public/CNAME`; custom domain set in
**Settings → Pages**, DNS `A` records to GitHub Pages); `https://<owner>.github.io/Quick-DICOM-Planning/` redirects there. The app is fully
static – scans are processed in the visitor's browser and never uploaded.

## Code layout

| File | Purpose |
| --- | --- |
| `src/codecs.ts`, `src/decodePool.ts`, `src/decodeWorker.ts` | Compressed DICOM decoders and the parallel decode workers |
| `src/dicom.ts` | DICOM parsing (dicom-parser), series grouping, slice sorting, volume assembly |
| `src/dicomMeta.ts` | Tag dictionary, metadata extraction, patient-name helpers |
| `src/tagViewer.ts` | Searchable DICOM tag viewer |
| `src/volume.ts` | Volume class, trilinear sampling, resampling (apply rotate/crop), demo phantom |
| `src/render.ts` | CPU reslicing of planes/lines with optional slab (average/MIP) and crop |
| `src/phantom.ts`, `src/phantomWorker.ts` | The demo volume, made in background workers with progress |
| `src/demoJaw.ts` | The demo's made-up lower-jaw scan (an iso-surface of gum and crowns matching the phantom) |
| `src/panoSampler.ts`, `src/panoWorker.ts` | The panoramic image sampled in background workers (shared memory where the page is cross-origin isolated) |
| `src/curve.ts` | Panoramic curve (centripetal Catmull-Rom, arc-length parametrised) |
| `src/app.ts` | Application state: orientation frame, crop, curve, implants, tangential plane |
| `src/main.ts` | Desktop entry: top bar, window / level, and the redraw that refreshes every panel when the state changes |
| `src/ui/shell.ts` | The `App` instance, status bar, loading overlay and small HTML helpers shared by all panels |
| `src/ui/layout.ts`, `src/ui/planLayout.ts` | The two layouts, mode tabs, panel rail and start screen visibility; ② Plan's resizable tiles |
| `desktop/`, `src/desktop.ts`, `src/ui/desktopUi.ts`, `src/ui/windowsApp.ts` | The Windows and Mac app: the Electron program (`desktop/mac.cjs`: what only a Mac needs) (serving the app, graphics card, files, update look-up), its installer settings and tests; the app's side (Settings section, new-version note) |
| `src/offline.ts`, `src/ui/offlineUi.ts`, `src/ai/modelCache.ts` | Offline use: the build's file list, downloading it into the cache, the AI model's own cache; the Settings section |
| `src/ui/lazy.ts`, `src/ui/waxLoad.ts`, `src/views/waxEditorClass.ts`, `src/viewerRegistry.ts` | Parts loaded when first used: loading note, offline message; the waxup editing and panel; the open mesh viewers (for the SpaceMouse) |
| `src/ui/files.ts`, `src/ui/save.ts` | Opening scans and projects (Open menu, Recent, drag & drop, files double-clicked in Explorer / Finder), saving and file delivery |
| `src/ui/install.ts` | Install app and the Windows / Mac double-click helper |
| `src/ui/reorientPanel.ts`, `curvePanel.ts`, `implantsPanel.ts`, `segmentsPanel.ts`, `nervesPanel.ts`, `scansPanel.ts` | One module per side panel: its controls and its refresh |
| `src/ui/viewSettings.ts`, `settings.ts`, `patient.ts` | Settings inside the 3D / panoramic views, the ⚙ Settings popover (input, SpaceMouse), the patient chip |
| `src/implantLibrary.ts`, `src/libraryFormat.ts`, `src/ui/libraryPanel.ts`, `src/views/implantSections.ts`, `src/views/panoImplants.ts` | Implant library: file format (shared by the three writers), catalogue, system meshes, sizes, abutments, import into the browser and versions; library implants and abutments in the slices and the panoramic |
| `src/creator/`, `src/libraryMesh.ts` | Library creator: its library model (open, merge, write), UI, and mesh work in workers (STL, reduction, axis detection, corrections, units) |
| `src/guide/`, `src/ui/guideLoad.ts`, `src/ui/tubePanel.ts`, `src/ui/pinPanel.ts` | Surgical guide: tubes and their collisions, anchor pins and their warnings, the guide's plan, the designer (loaded when it is first opened), its worker and the geometry engine (`engine/`: terrain of the passive model along the path, distance field of the guide, meshing, frame bars, shell supports, export with seat offsets, the calibration piece and its stroke font), the export dialog and the offsets kept in the browser |
| `src/waxup/` | Waxup: tooth library loader (BodyParts3D crowns, CC BY-SA 2.1 JP), model (arch placement, mirror), chain (contacts, tube, chain / single / tube, pins, setup in contact), sculpting, panel state and setup |
| `src/waxup/archScan.ts`, `src/waxup/idealPose.ts`, `src/waxup/autoPosition.ts` | Ideal tooth position: the arch read from the jaw scans, the pose of a missing tooth in it, and both in the app |
| `src/ui/waxNudge.ts` | Arrow keys and step buttons of the waxup |
| `src/views/waxupEdit.ts`, `src/views/waxContours.ts` | Waxup editing with the mouse in every view, tooth outlines in the slices |
| `src/history.ts`, `src/planHistory.ts` | Undo / redo: one history of the plan, split into channels (implants, curves, segments, nerves, scans, rulers) |
| `src/ui/undoUi.ts`, `keyboard.ts` | Undo / redo buttons and keyboard shortcuts |
| `src/ui/rail.ts`, `src/ui/popover.ts`, `src/ui/help.ts`, `src/ui/viewTools.ts`, `src/ui/recent.ts`, `src/ui/motion.ts` | Interface building blocks: panel rail, menus, shortcut sheet, view header tools, recent scans, springs (response / damping) for the interface motion |
| `src/views/View.ts` | Base view (canvas, zoom/pan/W-L), planar view, implant rasterisation & dragging |
| `src/views/MprView.ts` | Axial/coronal/sagittal MPR with Slicer-style rotation and crop box |
| `src/views/PlanViews.ts` | Planning axial, panoramic, cross-section and tangential views |
| `src/views/View3D.ts` | WebGL2 volume ray-caster with thresholds, segment labels, ray-traced implants and nerve tubes |
| `src/volumeTexture.ts`, `src/volumeTexWorker.ts` | The 3D view's half-float volume texture and brick maxima (empty-space skipping), made in a background worker |
| `src/segment.ts` | Label grid, threshold region growing (seeds replayed in order), separation cuts (plane / panoramic) |
| `src/nerve.ts` | Nerve canal model: point insertion, smooth centre line, implant-to-nerve distance |
| `src/safety.ts` | Safety margin round implants: the setting (kept in the browser), implant outlines (generic or from a library model), the zones as true offsets of them (and their 3D mesh), overlapping margins, tooth roots and nerves inside them |
| `mobile.html`, `src/mobile.ts`, `src/mobile.css` | Phone UI: MPR / Plan / 3D layouts, touch gestures, settings sheet |
| `src/uiMode.ts` | Phone detection and the desktop/mobile preference (mirrored inline in `index.html`) |
| `src/spacemouse.ts` | 3Dconnexion SpaceMouse input (WebHID reports, game-controller fallback) |
| `src/views/overlays.ts` | 2D overlays: segment tint/outlines, cut traces, nerve tube sections and projections |
| `src/implant.ts` | Implant/abutment model (platform/apex, MUA geometry) |
| `src/views/implantEdit.ts` | Shared implant editing: move, C/A rotation handles and the prosthetic axis top, diameter/length dragging |
| `src/meshio.ts`, `src/scans.ts` | STL / PLY / OBJ readers, scan model (placement, appearance, world-space cache) |
| `src/colors.ts` | Colours shared by the views and the CSS (the panoramic curve) |
| `src/affine.ts` | Rigid / affine transforms (always loaded: projects, scans, the waxup) |
| `src/ui/testingLock.ts`, `src/ui/testingPanel.ts` | The Testing panel: its lock, the list of its tools |
| `src/gingivaAlign.ts`, `src/gingivaWorker.ts`, `src/ui/gingivaPanel.ts` | Aligning an upper jaw without teeth: the gum–air edge in the CBCT, the gingiva scan on it, the denture by its fitting surface (in a worker), and the panel |
| `src/autoAlign.ts`, `src/alignTargets.ts`, `src/alignWorker.ts`, `src/autoAlignApp.ts` | Automatic scan alignment: the scan's crowns, the search over both jaws (in a worker), the crowns and enamel edges in the CBCT, the matched teeth |
| `src/timeline.ts`, `src/timelineBar.ts`, `src/ui/timelinePanel.ts`, `src/ui/followUpUi.ts` | Timeline: the patient's CBCTs, which one is shown and how it is sampled; the bar above the views; the panel; adding a CBCT and its alignment window (loaded when first used) |
| `src/cbctAlign.ts`, `src/cbctJaw.ts`, `src/cbctAlignWorker.ts`, `src/demoFollowUp.ts` | Automatic alignment of a follow-up CBCT: the search and fit on the grey values, the region of one jaw, its worker; the demo's made-up follow-ups |
| `src/register.ts`, `src/alignUi.ts`, `src/meshViewer.ts`, `src/meshgl.ts` | Scan alignment: point pairs (Horn), k-d tree ICP, automatic surface matching; placement dialog and two-pane alignment workspace; WebGL mesh rendering |
| `src/views/scanContours.ts` | Scan outlines in planar views and the panoramic |
| `src/stl.ts`, `src/exportStl.ts` | STL export: marching-tetrahedra iso-surfaces, cavity filling, cone/tube solids, binary STL writer, export dialog |
| `src/ai/teethPlan.ts`, `src/ai/aiClasses.ts` | TotalSegmentator's teeth model: its plan, classes and credits, finding the teeth, joining split teeth, crowns per jaw; the classes stored by the app and how the results of the two models combine |
| `src/ai/dsPlan.ts`, `src/ai/dsEngine.ts` | DentalSegmentator: nnU-Net constants, tile grid, Gaussian weights; sliding-window engine (tile input, blending ring buffer, resampling to the label grid) |
| `src/ai/dsWorker.ts`, `src/ai/dentalSegmentator.ts` | Model download/cache, ONNX Runtime Web (WebGPU / WebAssembly) in a worker; dialog, progress and credits |
| `public/models/dentalsegmentator/`, `tools/dentalsegmentator/` | The converted model (CC BY 4.0, Dot et al.) and the conversion scripts |

## Limitations

- Not decoded yet: JPEG Extended 12-bit (.51), HTJ2K, deflated transfer syntax and colour images – convert first, e.g.
  `gdcmconv --raw in.dcm out.dcm`.
- Very large volumes (> ~260 M voxels) are downsampled ×2 on load to fit in browser memory.
- Every CBCT of a timeline stays in memory at full size (0.2–0.5 GB each for large fields of view): many large ones need a
  computer with enough memory.
- Segmentation labels use the same grid as the 3D texture (≤ 48 M voxels), so very large scans are segmented at reduced
  resolution.
- The automatic segmentation needs a desktop browser; without WebGPU it runs on the CPU and can take a long time for
  a large field of view (use the crop box or *Fast*).
- Not a medical device; for demonstration/educational use only.
