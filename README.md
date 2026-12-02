# SRT Telemetry

Sooner Racing Team’s Raspberry Pi logger records VN-300 motion and GPS, MoTeC CAN, steering, airspeed, and mass flow. The web dashboard shows live sensor data, lap timing, and saved runs.

## Connect and record

1. Join the car router’s Wi-Fi and open `http://<pi-ip>:8080/`. Check the router’s client list for the Pi’s IP if it changes.
2. The console opens on **Live**. Edit the run info and use **Start stream** to check readings before recording. Open **Vehicle Dynamics** for lap timing and the GPS trace.
3. Flip the dash **LOG** switch on to record and off to stop, or use **Start Log** and **Stop Log** on the dashboard. When CAN and RPM auto-logging are enabled, engine speed starts a run at the configured threshold and stops it after 12.5 seconds below it by default. The physical switch holds recording on until you flip it off. Check **Setup → CAN & connection settings** for the installed threshold and delay.
4. After the logger finishes saving, open **Sessions → Download .ld** and open the file directly in MoTeC i2 Pro. The LD includes the available vehicle dynamics channels. Use **Timeline** to compare channels or **Download ZIP** for raw captures and metadata. If a run was interrupted, use **Recover .ld** when available.

**Shut down before unplugging.** Hold the car’s IMU shutdown button for five seconds or run `sudo shutdown -h now` over SSH. Wait for the Pi’s green activity LED to stop blinking before disconnecting power. Unplug the shut-down Pi after use because the car battery feeds it through a 12 V to 5 V converter.

## Replay a recorded run locally

```sh
.venv/bin/python app.py --web-only --dashboard-host 127.0.0.1 --dashboard-port 8080
```

Open `http://127.0.0.1:8080/track` and select **Choose .ld file**. The new run plays from the beginning. Use **Pause** to hold the current frame, drag the timeline to seek, or step with **Previous lap** and **Next lap**. Hover over a shaded timeline block to see the event, start time, and duration when available. Click a block to jump to its beginning. **Stop replay** returns to the bench display. You can still preselect a file with `--replay-ld /path/to/run.ld`.

The Vehicle Dynamics replay uses the full recording to find the most consistently repeated circuit and calculate GPS crossing times. Click or tap anywhere on the current lap’s GPS trace to seek to that point. With the trace focused, use the arrow keys and Enter. The selected time determines the completed laps, active lap position, and delta. The delta uses the best comparable lap completed by that time. To set your own lap point, select **Set lap point** and choose a moving section of the GPS trace. During live driving, automatic timing starts once the console observes enough repeat circuits to confirm a lap point.

Replay can also recognize short left and right skidpad circles. When it finds a complete two-right, two-left sequence across the shared timing line, it marks the second lap in each direction as the timed lap. Those times are GPS estimates. [Formula SAE skidpad event format](https://www.fsaeonline.com/Page.aspx?pageid=f7482a82-8d4c-4b30-b151-0ca578e9449a)

**Vehicle attitude** shows the 2027 frame and aero geometry from the team's STEP export with live or replayed attitude and acceleration. Wheel placement and motion are illustrative. The Pi serves the model on its local network, and the panel can use a schematic if the browser cannot render the CAD mesh.

**Cornering dynamics** includes a 30-second G–G plot, a rear view of the same car model and live left/right roll fits from qualifying corners over the last 60 seconds. A verified road bank and vehicle reference frame make the roll estimate road-relative. Replay uses available saved values and calculates missing estimates from recorded inputs and the [vehicle profile](docs/I2_VEHICLE_DYNAMICS.md). Hover over unavailable results to see the missing input or quality limit.

Open the **Vehicle Info** page to enter mass, corner weights, geometry and roll references between runs. The page also contains the browser's **Brake bar range** setting.

## Install or update

From the repository directory on the Pi, run:

```sh
sh deploy/install.sh --check
sh deploy/install.sh
```

The installer preserves settings and calibrations on updates. The default install directory is `/home/vectornav/vn300_tools`. Logs use USB storage when available and otherwise go to `~/vn300_logs`. Restart the service between runs after changing device settings.

```sh
systemctl status vn300-button-logger.service --no-pager
journalctl -u vn300-button-logger.service -f
```

## Sensors and older logs

| Input | Connection and setup |
| --- | --- |
| VectorNav VN-300 | USB serial at 921600 baud by default. Keep the two GNSS antennas on their assigned ports. |
| MoTeC CAN | USB CAN adapter, such as the Kvaser Leaf Light v2. Enable CAN and select the decoder in **Setup**. [CAN mapping and units](docs/MOTEC_CAN_UNITS.md) |
| Steering and airspeed | Arduino Uno over USB. [Arduino sketch](arduino/analog_telemetry/analog_telemetry.ino) |
| SFM3505 mass flow | Direct Pi I²C connection. [Wiring and setup](docs/SFM3505_SETUP.md) |

For older CSV runs, download the offline tools from **Sessions**. Open [SRT Telemetry Viewer](SRT%20Telemetry%20Viewer.html) to plot channels or use the [CSV-to-MoTeC guide](docs/CSV_TO_MOTEC.md) to convert a run to `.ld`.

For post-run roll, lateral force and tire-slip analysis, see the [i2 Pro vehicle dynamics setup](docs/I2_VEHICLE_DYNAMICS.md).
