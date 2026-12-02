# SRT Telemetry design system

## Design direction

Build an acquisition console with a graphite dark mode by default and a daylight-readable light mode. A shallow graphite bar holds team identity, panel reachability, recording controls, and the Light mode toggle on every dashboard route. The toggle remembers the browser preference. The workspace uses squared rows, strong text and quiet rules. The first view is a live acquisition worksheet with an aligned channel register and a narrow device and health column. A crew member can check the recorder, identify the source of a missing reading, and find the current run in one scan.

Take the channel-first worksheet structure from [MoTeC i2 Pro](https://www.motec.com.au/products/I2), clear separation of signal and health views from [Grafana](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/), and a consistent shell and quiet controls from [Linear](https://linear.app/now/how-we-redesigned-the-linear-ui). The team brief sets the visual direction with a restrained neutral palette, Sooner crimson, compact layout and outdoor legibility.

## Baseline review

The original site rendered without document-level overflow at 1440, 820 and 390 CSS pixels. At phone width, the masthead consumed roughly the top third of the viewport and the session filters obscured all runs. The speed tile and repeated crimson buttons competed with alerts, while an old number remained visible in a prominent tile after its source went stale. The Sensors tree hid readings several disclosure levels deep. The front page mixed lap timing and acquisition, grouped connection and logging inconsistently, and exposed recording without elapsed time. Session cards mixed identifiers, sizes, course and source in a long text line. The viewer and converter had distinct control styles, and the converter channel table compressed technical identifiers into narrow columns. The initial implementation already had useful local plotting, search, native controls and direct URLs worth retaining.

## Tokens

| Token | Dark | Light | Role |
| --- | --- | --- | --- |
| `--shell` | `#101419` | `#22272b` | Masthead |
| `--bg` | `#12171d` | `#f3f4f3` | Workspace |
| `--surface` | `#1d252e` | `#ffffff` | Data and forms |
| `--soft` | `#182029` | `#f6f7f6` | Column headers and grouped readouts |
| `--ink` | `#edf3f8` | `#192125` | Labels, values and titles |
| `--muted` | `#aebecb` | `#4e5a60` | Supporting text |
| `--line` | `#364551` | `#d7ddda` | Section rules |
| `--control-line` | `#718494` | `#838f91` | Borders of input controls |
| `--crimson` | `#ffadb5` | `#841617` | Links and selected workspace |
| `--action` | `#a12e41` | `#841617` | Primary action fill |
| `--positive` | `#72dda2` | `#176239` | Ready or ahead of reference |
| `--caution` | `#f3cb7a` | `#7a4b07` | Stale, checking, or low storage |
| `--danger` | `#ff929c` | `#a1242a` | Error, disconnected, or behind reference |

Use native sans for interface text and native monospace for identifiers and measurements with tabular lining numerals. The scale is 12 px labels, 14 px controls and body, 16 px section titles, 24 px page titles, and up to 24 px for timed values. Use 4 px spacing increments, 4 px corners, 34 px compact controls and a 44 px target for capture actions on touch devices. Focus rings use visible outlines. Chart colors distinguish series and are independent of status colors.

## Layout and components

- **Shell.** Keep Start/Stop Log and Start/Stop stream reachable from every workspace. Give actual recording, pending start, saving, and offline separate labels. Use a grouped side navigation on desktop and a full-width navigation on narrower screens. Preserve direct links to each workspace.
- **Live telemetry.** Put current readings in source-labelled rows, with aligned value, unit and state. Group acquisition sources and storage/CPU/logger diagnostics separately. Place run metadata by the page heading and allow inline edits.
- **Track and Sensors.** Keep lap and motion numbers above the GPS trace, driver inputs, and vehicle attitude. Color the live trail by decoded gear and pair the current marker with speed in mph. Hover, tap, or use the arrow keys to inspect captured speed along the trail. Use the dashed best lap as a position reference and gray for traces without matching gear samples. Keep completed runs and diagnostics lower on the page. Put the sensor filter directly above grouped readings and keep CAN scaling with the corresponding channel.
- **Track color.** Alternate cyan, orange, mint, pink, yellow, and violet for gears 1 through 6. Tune swatches to the map background in each mode and use matching colors in the legend. Use green for a negative live delta and red for a positive live delta. Keep the numeric sign visible in both modes.
- **Sessions.** Show recorded runs as rows with dedicated ID, date, driver, test and size fields. Keep the primary download and timeline links visible. Use disclosure for individual files and secondary filters. Link to the offline tools from the import area.
- **Timeline, analysis and models.** Keep source selection and inspection controls close to the resulting plots and jobs. Use native disclosure for advanced settings. Align plot time axes and reserve space for the cursor readout.
- **Setup and offline tools.** Use the same control hierarchy, row rhythm and focus treatment in configuration, calibration, file import and conversion. Put setup jump links above the sections and keep configuration status by its action.

## Live data and rendering

- Use the server's connection status, packet age and integrity flags. Live readings require a valid current value. Stale readings may show their explicitly labelled last value in detailed inspection. The primary register uses an em dash. Use text to distinguish waiting, unavailable, invalid, stale, disabled, and disconnected states. A healthy CAN bus is evidence of bus traffic and decoding. The logger reports no independent ECU heartbeat.
- Show recording elapsed time on the logger's sample clock when provided and label a delayed clock as the last sample. Timing laps have their own clock. Present missing storage totals or temperatures as unavailable.
- The Track pedal bars use decoded CAN throttle position and front and rear brake pressure. Both pressure bars share a browser-local 10–1,000 psi default display range. Changing the range changes the fill only. The attitude diagram uses VN300 yaw, pitch, and roll and assumes the IMU body axes align with the car. Show gravity-compensated linear acceleration when all three VN300 linear axes are available. Otherwise label the logger's acceleration readings as body acceleration.
- Keep the interface local and dependency-free. Poll sequentially, update text and state only on change, and leave hidden workspaces out of rendering. Keep continuous readings out of live regions and announce state transitions and user-action results.

## Verification

Reviewed the console routes, generated analysis report, CSV viewer, and converter in Chromium at 1440 × 900, 820 × 1180, and 390 × 844. The fixture matrix covers running, saving, loading, empty, stale, invalid, disconnected, and log-error states. The main text and status pairs tested exceed 6.6:1 contrast. The focused keyboard path starts with the skip link, and wide engineering tables scroll within their own regions. Local screenshots are in `archive/build/telemetry-redesign-qa/`.
