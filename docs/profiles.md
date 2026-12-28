# Settings profiles

Settings → Machines and Settings → Materials share a local draft. Apply saves
it to `profiles.json` in Electron's user data directory, Cancel discards it and
Undo in the footer shows up when something was removed or replaced, until the
next change. The layers of
the machine in use decide what each line is exported as and how long it takes;
nesting does not use them.

Cut time and cost estimates use the machine in use: its hourly rate, and for each
layer the speed, passes and pierce time it has for the sheet's material
(`layerPlan` in `shared/profiles/machines.js`, `layerMinutes` in
`shared/units.js`). Each value a cutting layer lacks comes from the machine's own
estimates. Lines without a layer are timed at the machine's general speed. The
currency is in Settings → General.

- **Materials** is one list for every machine: name, thickness, grade and
  category. Each opens as a page. Duplicate keeps all but the thickness. Part
  spacing, sheet margin and rotation stay in Settings → Nesting.
- **Machines** lists the machines. One opened is a short overview with its
  estimates; its details, its ordered layers and its presets open as pages of
  their own.
- **Layers** say which lines are done, how and in what order. They are the same
  for every material and hold no cutting values.
- **Presets** hold the cutting values, one preset for each material of the
  machine, with a page for each layer in it. Values are typed there or come from
  an NCE file. A cutting layer without a speed shows the machine's own.
- The **sidebar** shows the machine in use and changes it
  (`views/machine-picker.js`).
- **Sheets** pick a material from the same list (`views/material-picker.js`). A
  link in the dialog opens the list in Settings; a material added there is chosen
  on return.

## Layers

The list order controls the order of operations and breaks ties between
equally specific matches. The CAM Layers view, playback, estimates and export
use the same plan in `main/utils/cam/layers.js`.

1. Manual choices win. A single copy can override the choice for its part.
2. The small-hole rule applies to closed inner contours up to `maxSize`.
   Engraving and named non-cutting layers remain protected.
3. Automatic layers match the drawing layer name and comma-separated aliases
   in `sourceLayer`, ignoring case.
4. Automatic layers can match the original DXF color in `sourceColors`.
5. Other lines use the machine defaults. Mark or Engrave takes engraving and
   labels. Cut takes other lines. Disabled or manual non-cutting layers reserve
   their names and colors from the default cutting layer.

Open a machine layer's advanced settings and select automatic assignment.
In **Match DXF colors (ACI or HEX)**, click the numbered swatches or enter a
comma-separated list such as `3, 5, #12AB34`. Leave it blank to disable color
matching. An ACI number from 1 to 255 matches the original index. A hex value
matches exact resolved RGB, including indexed colors. A true color overrides
its compatibility index. Entity overrides take precedence over inherited layer
colors. Theme adjustments and fallback swatches never drive matching.

The import preview uses the drawing colors. Hover a layer tab for the source
value. The CAM Layers tool shows assigned machine colors and the selected
line's source color in its menu. Touching segments with different colors can
have different operations. All cut lines also receive layers set to `every`
unless manually assigned. See `docs/cam-integration.md` for line selection.

In DXF export, default and same-name automatic matches keep the drawing layer.
An alias or color match uses the machine layer name. An explicit `dxfLayer`
overrides both. A line with two layers is written once for each. Lines without
a layer are written as drawn, last. The existing AC1015 writer uses indexed
colors, so arbitrary RGB values may look different in exported DXFs.

## Presets from a Weihong NCE file

One NCE file saved from NcEditor holds the cutting values for one material. On a
machine with the Weihong controller, a preset's page has **Import NCE**, which:

- links the cutting layer to the first layer in the file (A0) and the marking
  layer to the second (A1), and adds a layer the machine does not have yet;
- copies Feedrate (mm/min), CutPower (%), CutFrequency (Hz), CutDutyCycle (%)
  and CutFocusPos (mm) for display and cut times. Kenzap shows them read-only,
  because an export writes the file's own values.

Each layer's page in the preset changes which of the file's eight layers it
uses. **All parameters** on the preset's page opens a read-only list of everything in the file, with
a filter and a comparison of two records. A0–A7 and B0–B15 are the two tables and the native
index. Table B repeats the eight layers of table A, once per piercing stage.

**Replace file** keeps the chosen layers. So does the same machine's next
material. **Remove file** leaves the values, which can then be edited; **Remove
preset** takes the material off the machine. A file no material uses is dropped.
Other controllers leave files inactive.
`nce.applyPreset` in `shared/profiles/nce.js` does this; the pages are in
`renderer/views/settings-profiles.js` and `renderer/views/nce-presets.js`.

### Reader and storage

The local file picker accepts one NCE file up to 64 MiB. The reader in
`main/formats/nce/reader.js` checks the WEIHONG-NAIKY signature and locates
one pair of contiguous counted tables. `shared/profiles/nce.js` validates
lengths, indices and record structure. The two tables are saved together as
base64 in the machine's `nceSources`. The digest identifies the original table
bytes. Duplicate tables on the same machine reuse the first source. The
original path, drawing geometry and controller commands outside the tables
are not copied. The source file is never edited.

Reader version 1 supports the observed `naiky-8-16` layout. It uses GB18030
for display and keeps raw bytes, including nested fields, unknown parameters,
duplicate keys and numeric precision. Native actions are inert text.
`recipe.native` references the source ID, table and index. These remain
separate from editable Kenzap parameters. A source also keeps the 64-byte
header of its file, which exports need. Import a file again if its source was
saved without one. Add a variant-specific decoder and regression fixtures
before accepting another layout. Retain the decoder for saved sources.

## Exporting NCE files

Settings → Export → File format → NCE writes one file per sheet for Weihong
NcEditor. The format is offered while there is a machine with the Weihong
controller; without one it goes back to DXF. It needs that machine in use and, for the sheet's
material, a preset that covers every layer the sheet uses. Otherwise nothing is written and the export
window says what is missing.

- `main/formats/nce/paths.js` turns the sheet into cutting paths: marking
  layers first, then each part in the cutting order, holes before the outline.
  Lines that meet become one path, so they are pierced once. Marking lines go
  to the nearest next one within a part. Arcs and circles stay arcs. Splines
  and ellipses become short lines.
- `main/formats/nce/writer.js` writes the drawing, the paths and the imported
  tables, byte for byte, below the imported header with a new Adler-32
  checksum. Values typed in Kenzap never reach the file. A record of table B
  stands for the same layer as in table A (its index modulo 8).
- Lead-ins and tabs are left out, and the export says so: how NcEditor stores
  them is not known. The sheet outline is never written, as it would be cut.
- 12 bytes of the header (38–49) are not understood. NcEditor opened generated
  files that carried those of another file. Paths beyond 1365 segments are
  split, because longer blobs have not been seen.

Open every new kind of job in NcEditor and check layers, order and shapes
before cutting.

## Editing the bundled catalog

- `shared/profiles/machines/*.json` defines each machine type's controller IDs,
  capabilities and operations (a layer's type). Include `generic` and the default operation
  `cut`. Give the type a stable ID and a `profiles.<id>` translation.
- `shared/profiles/controllers/*.json` defines the display name for each
  controller and any additional capabilities or operations. A listed
  controller is an editor preset, not a verified machine writer.
- `shared/profiles/definitions/*.json` defines the fields in display order.
  Machines, materials, layers and recipes each have a separate file.
  A field uses its `label` translation key or defaults to `profiles.<key>`.
  Optional `requires` names a capability. Optional `operations` limits the
  field to those operations. Both conditions must hold when both are present.
  Set `advanced` to true for fields behind the disclosure.
- `shared/profiles/catalog.js` discovers bundled machine and controller JSON
  when Electron starts. Restart after editing the catalog. No network lookup
  or executable plugin is involved.

For example, the recipe field below appears only on machines with the
`scan` capability when editing an engraving layer.

```json
{
  "scan": {
    "kind": "length",
    "positive": true,
    "step": 0.01,
    "operations": ["engrave"],
    "advanced": true,
    "requires": "scan"
  }
}
```

Lengths are stored in mm and speeds in mm/min. The editor converts those
values for display. Other numeric fields use their declared unit. Empty
recipe inputs omit the value. Zero is distinct from an empty field.

## Stored relationships

Materials are shared. A machine lists the ones it has values for in
`materialIds`. Each layer belongs to one machine. A recipe links one material ID
and one layer ID; the layer's machine must list the material. Names, colors and
controller indices are editable and are never foreign keys. Duplicating a
machine copies its layers and their recipes. Changing a machine's type,
controller or a layer's type drops the layers and parameters it no longer has.

A sheet stores `materialId` and the material's name as text (`material`), which
is what lists, exports and reports show. The text follows a rename and remains
when the material is deleted. Older sheets only have the text.

The main process validates the entire draft, checks its revision and replaces
the file atomically. Older files upgrade in memory and are written in schema 8 on
the next profile edit. Native sources and links are optional. Schema 7 added
source color lists, initially empty. Up to schema 4 layers had no rule and a `priority`: the one
that set the cut time now takes everything else and the others wait to be chosen
by hand, so exports and times stay as they were. Schema 5 had the rules `rest`, `dxf` and
`marks`, which are `auto` now. Schema 2 kept materials per machine: equal ones are
merged, and one whose category differs keeps its own entry, named after its
machine. Its unused spacing, margin and grain values are dropped. Up to schema 3 the
default speed, pierce time and rate were app settings: every machine takes them
over, or `starter` holds them for the first machine added. Plan a migration before
changing required fields, removing supported values or renaming existing keys.
Never repurpose an existing key for a different unit.

Run `npm test -- profile`, `npm run test:profiles-ui` and `npm run verify:i18n` after catalog edits.
