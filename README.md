# Track Profile

A local browser tool for drawing a route on a 3D scan and producing a true-scale terrain profile.

## Run

On this computer, double-click `Start Track Profile.cmd`. It opens `http://127.0.0.1:5173` in your browser. Leave the command window open while using the app. This serves the built `dist` folder and requires Node.js (it installs dependencies and builds on first run if needed).

To install dependencies, develop or rebuild, install Node.js 22.12 or newer, then in this folder run:

```powershell
npm install
npm run dev
```

Open the local address printed by Vite. Run `npm run build` to update the `dist` folder used by the Windows launcher after changing the code. The app runs in your browser and does not upload scans or projects. The first dependency installation requires internet access.

## Use

1. Select **Load scan files** and choose one GLB, or a glTF and all of its accompanying textures and binary files together, or an OBJ together with its MTL material file and texture images (without the MTL file the scan is shown untextured). Compressed formats requiring external decoders are not supported. USDZ and BLEND must be converted to glTF/GLB first.
2. Orbit (drag), pan (right-drag) and zoom at the cursor (scroll) work in both modes. In **Draw** mode, click the scan to add a point, click on the route line to insert a point, drag a point to move it, and select a point and press Delete (or **Remove point**) to remove it. **Navigate** mode locks the points against accidental edits. Undo (Ctrl+Z) covers point, route and dimension changes.
3. **Routes**: **New route** adds another route. Click a route to make it active (its profile is shown), rename it in place, change its colour with the swatch, hide or show it with the eye icon, or delete it.
4. The lower graph shows cumulative horizontal route distance against height for the active route. Scroll zooms at the cursor and dragging pans; **Fit profile** resets the view. The grid refines down to 10 cm when zoomed in. Horizontal and vertical metres always have equal pixel scale.
5. **Dimension** (or key D) draws SketchUp-style dimensions in the profile: click the start, click the end, then click to place the dimension line. **Angle** (Winkel) measures the inclination of a line against the horizontal, for example a take-off or landing angle: click two points on the ramp (for a take-off, just before the lip and the lip itself), then click to place the arc. The arc sits at the end nearer to where you click, and the value is shown in degrees with one decimal. Because the profile is drawn 1:1, the angle on screen is the true angle. **Height** places a level marker: click the point, then place the label (shown relative to the local zero). Points snap to the terrain line and existing dimension ends; hold Shift to lock the second point horizontally or vertically, and Alt to place freely. Dimensions are anchored to places on the terrain, so they move along when the route is edited (for example when the start is moved). Right-click a dimension to change its type, hide or delete it. A crosshair with axis read-outs shows the exact distance and relative height under the cursor. Click a dimension to select it, drag it to move the line or label, drag its square handles to move the measured points, and change its type or delete it (Delete key). Values are shown in metres with two decimals.
   The **Layers** panel in the 3D view shows and hides routes, route points, the profile cursor marker and each dimension, and lets you select, retype or delete dimensions. Hidden dimensions are not exported.
6. Enter a local model height as zero, or click **Set zero from profile** and select a profile point. **Select two profile points** measures horizontal distance, height difference, sampled surface distance and gradient.
7. **Export…** opens a preview. By default it uses the current 3D camera and profile view, and includes the 3D view with labelled start and end (no intermediate points) plus a top-view overview, so the profile can be located on the terrain. **Routes in the 3D view** chooses between only the profiled route (with start and end labels) and all routes as a route overview (each labelled with its name, plus a legend with lengths; hidden routes are included). **Terrain profile only** exports just the profile at full size in a chosen image format. Dimension values are exported as plain text without boxes. In the preview you can orbit, pan and zoom the 3D view and zoom and pan the profile directly; a slider sets the size of profile text and dimensions. Other options: facility name, address and scan date (shown under the title; the date defaults to the scan file's date), top-view format (3:4 portrait, 4:3, square), size and framing, side-by-side layout, whole profile, image width and title. The PNG is named after the route.
8. **Save project** saves one `.trackprofile` file (a ZIP archive) with all routes, dimensions, areas, facility name, scan date and settings **and the scan files themselves**, named after the facility (or the scan). **Open project** shows a loading bar and reopens it completely, without selecting the scan again. To use a different or updated scan, choose **Replace scan…**: routes, dimensions and areas are kept at their model coordinates. Older `.json` projects still open: in Edge and Chrome the scan is reloaded from where it was opened before; otherwise select the scan. If the selected scan differs from the one the project was saved with, the app asks whether to use it anyway. Saving again turns the project into a `.trackprofile` file.
9. After loading a scan, a dialog asks you to frame the **top view for exports** (format 3:4, 4:3 or square; drag to move, scroll to zoom). Exports use it by default; it is saved with the project and can be changed later with **Set export top view…**.
10. The profile shows a **rider silhouette** at the start for scale: a 1.80 m rider behind an enduro bike (29" wheels, 1.25 m wheelbase) facing the end of the profile. Turn it off under Layers → Display.
11. **Compare an edited version** (Bearbeitete Version vergleichen…): load a second scan of the same area, for example the scan after shaping it in a 3D program. Both files must use the same coordinates. A slider then blends from the original (0 %) to the edited version (100 %): every point moves straight up or down, linearly with the slider, from its original height to the edited height at the same position, so you can see where earth is added or removed, while the textures cross-fade. The status shows the largest fill and cut. Routes, their 3D line and the terrain profile follow the slider and show the in-between state. Each dimension belongs to the state it was drawn at and is shown only there; the slider snaps to those states (tick marks), the Layers panel labels them, and clicking such a dimension there moves the slider to it. Area volumes follow the slider as well (a coarse preview while dragging, the exact value when released). Saving the project also packs the edited version and the slider position into the `.trackprofile` file, so opening it restores the comparison as well; older `.json` projects reload it in Edge and Chrome from where it was opened (otherwise the app names the file to select). Preparing the comparison casts one vertical ray per vertex of both scans, which takes a few seconds for scans with millions of vertices.
12. The buttons under the scan name (or keys 7, 1, 9, 4, 3, 5) jump to the Top, Front, Back, Left, Right and 3D views of the scan; **Route** (key F) zooms to the active route from the current direction.

## Accuracy and limitations

- glTF and OBJ units are treated as metres with Y up (for glTF after the model's transforms). Export OBJ scans in metres with Y up. The scan's actual scale and accuracy depend on its source. No calibration or surveyed altitude is inferred; height is relative to the chosen local zero.
- Vertical rays select the topmost scanned surface. Trees, riders and other objects can therefore appear in the profile. Holes appear as gaps, and measurements crossing gaps are unavailable.
- The user interface is in German. Dimension values are shown rounded to 0.05 m steps.
- The default sampling interval is 0.05 m. Reduce it to capture narrower features, subject to the 20,000-sample limit; the app reports when that limit increases the effective interval. Features narrower than the sampling interval may be missed.
- The editable spline can deviate from the drawn control points between them. Check its position on the scan, especially around sharp turns.
- For glTF and OBJ files, companion files must have unique filenames, and remote asset URLs are not loaded. Reopening a project verifies the selected file contents; select the same set of files.
- The profile is not vertically exaggerated. A long route with small height variation can appear nearly flat until uniformly zoomed; a 1:1 fit is retained in the PNG.

## Development

Run `npm test` for focused geometry tests and `npm run build` for type-checking and the production build.
