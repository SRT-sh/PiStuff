# SRT vehicle dynamics in MoTeC i2 Pro

Use i2 Pro to review runs. The Pi appends the available vehicle dynamics channels to the primary LD automatically at stop, whether the run was started by the LOG switch, the dashboard or RPM. Download that one LD from **Sessions** and open it in i2 Pro.

## Configure the Pi once

The installer creates `config/vehicle_dynamics.json` from the [vehicle setup template](../config/examples/vehicle_dynamics.json) on first install or update and keeps existing values. Open **Vehicle Dynamics → Vehicle info** between runs to save mass, corner weights, chassis geometry and roll references. Edit the profile on the Pi to set up sensor alignment, steering and suspension calibration. The logger reads the active file at the start of each run. Keep a copy for each car, setup and driver. Label each value as measured, estimated, calculated or unknown, and document its datum and provenance.

Enter all four corner weights with the car empty of its driver. If mass with driver is blank, the estimate is the summed corner weights in N divided by 9.80665 m/s² plus 102 kg. Enter a loaded CG to estimate the axle split with those corner weights. Older profiles can still use their original loaded corner weights when unloaded weights are absent. [Formula SAE anthropometric reference](https://www.fsaeonline.com/content/FSAE%20Rules95th_2016.pdf)

With the blank profile, the logger writes GPS and available sensor-frame diagnostics. Load a calibrated profile to produce CG acceleration, force, slip and suspension channels when the inputs pass the quality gates. The session metadata lists the generated channels and reports the per-direction roll fits. With a known road bank, valid slopes also appear in i2 as the run-level `SRT Roll Fit Left`, `SRT Roll Fit Right` and `SRT Roll Fit Both` channels. Finalization streams the data from disk. If optional analysis fails, the logger still attempts to publish the raw-sensor LD and records the error in session metadata.

## Historical recordings

The Vehicle Dynamics page fills missing replay values from the raw `.ld` channels and the vehicle profile loaded when you open the run. Valid values saved in the log take precedence. Replay roll fits use qualifying corners across the whole run. Hover over an unavailable result for its missing input or quality limit. Reopen the run after editing its vehicle profile.

The same analysis can add channels to historical SRT LD copies. With Python 3 installed, run the following commands from the project directory.

```sh
python3 vehicle_dynamics.py "path/to/original.ld" --inventory
python3 vehicle_dynamics.py "path/to/originals" --backfill "path/to/enriched"
```

Use `--vehicle path/to/profile.json` if you have a profile for that car and setup. The output directory contains one complete LD per input with its original filename. Runs with only steering or airspeed retain those channels. Without sensor alignment, qualifying fits are saved as `SRT Sensor Roll Fit Left`, `Right`, and `Both`. Replay identifies these estimates as sensor-frame fits with unknown road bank. For a detailed re-check, run the tool on one LD and use repeatable `--window START END` arguments to fit vetted time ranges in seconds. The optional `--out` mode emits a lightweight companion for troubleshooting.

## Logging audit

| Signal | Existing channels | Status and units |
|---|---|---|
| VN300 attitude | `Roll_deg`, `Pitch_deg`, `Yaw_deg`, Common/Attitude quaternion and YPR fields | Degrees. Yaw is heading relative to true north. |
| Angular rates | `Common_AngularRate_{X,Y,Z}_rps`; IMU and uncompensated rates also retained | rad/s. The calibrated planar model uses vehicle Z rate. |
| Acceleration | `Attitude_LinBodyAcc_{X,Y,Z}_mps2`, `Attitude_LinAccelNed_{N,E,D}_mps2`, `Common_Accel_*` and raw IMU signals | Linear acceleration is bias-compensated with modeled gravity removed. Existing `Longitudinal_G`, `Lateral_G` and `Vertical_G` use Common Accel. Use the linear channels for inertial force estimates. |
| Fused INS position and velocity | `Latitude_deg`, `Longitude_deg`, `Altitude_m`, `Vel_{N,E,D}_mps`, `Ins_VelBody_{X,Y,Z}_mps` | Position in degrees/metres, velocity in m/s. Legacy speed channels include the Down component. |
| Primary GNSS | `Gnss1PosLla_*`, `Gnss1VelNed_*`, receiver fix, satellites, DOP and time tags | New `GPS Latitude`, `GPS Longitude`, `GPS Speed` and `GPS Heading` use primary receiver data with a 3D, SBAS, RTK float or RTK fixed fix and a 0.5 s freshness limit. Speed is horizontal in km/h, heading is course over ground in degrees and goes blank below 1 m/s. The 100 Hz stream carried about 5 distinct receiver epochs per second in the reference runs. |
| INS quality and time | `InsStatus`, `Ins_PosU_m`, `Ins_VelU_mps`, CRC, receiver fixes and startup/GPS/UTC clocks | Binary attitude uncertainty is absent in the supplied logs. The parser now supports a packet variant with `Attitude_YprU_{Yaw,Pitch,Roll}_deg`. The sensor must be configured to send it. ASCII `VNINS` has scalar attitude uncertainty and a hexadecimal status word. |
| Steering | Arduino raw, `Steering_Angle_deg`, calibration flag and voltage where available. CAN has `Steering_Angle` on 0x656. | The Arduino angle is a steering command. Map it to actual road-wheel angles. ECU steering was fixed near 3276.7° in the runs checked. Some Arduino logs have gaps and rail readings. |
| Brake, throttle and RPM | Rear brake 0x114/0x655, front brake 0x118, throttle position/pedal/aim and engine speed 0x640 | kPa, percent and rpm in the current map. Some old front-pressure channels contain a fixed sentinel or carry legacy `source units`. |
| Wheel speed and suspension | Four wheel speeds on 0x648 | km/h. Wheel values can be fixed at zero while the car moves. No suspension channels were found in the supplied logs. |
| Other channels | Optional DBC, M1 CAN map, Arduino airspeed and SFM3505 mass flow | The [273-row CAN map](../config/motec_can_signal_map.csv) defines potential decoded signals and units. Use the LD inventory for actual per-run channels. |

Of the 37 reference LDs, 35 contained binary VN300 channels at 100 Hz, 23 CAN, 32 steering/airspeed and 16 mass flow. Group presence alone gives no indication of sensor validity. CAN and Arduino rates are inferred from arrival spacing. Bursty delivery can distort inferred rates, and two samples can land in one LD slot. Blank slots use NaN. Raw serial packets and optional raw CAN BLF capture preserve the source streams for reprocessing. The native writer and browser CSV converter now preserve latitude, longitude and recognized large time counters as float64.

VN300 sample time is based on sensor startup time anchored to Pi receipt. CAN uses backend receive time when credible and falls back to Pi receipt. Arduino uses Pi receipt. All share the run origin. Actual sensor, USB/serial transport and anchoring delays remain unmeasured. Recent binary captures include `VN300_Receipt_Time_s` to assess this. Bench-log a common time reference or measure phase delay on repeated steering sweeps before transient tire work. Historical `Common_Deltas_DeltaTime_s` has negative values in healthy recordings. Exclude it until its mapping is verified against the firmware-specific ICD.

The standard packet is 506 bytes. The supported `YprU` layout is 518 bytes, about 56% of a 921,600 baud 8N1 link at 100 Hz. Back up the sensor configuration and verify firmware, the active binary output register (75–77), CRC and queue depth before changing the output mask on the Pi. The logger accepts both supported layouts without writing sensor settings.

[VectorNav VN-300 ICD](https://www.vectornav.com/resources/detail/vn-300-icd) · [VectorNav user manual](https://www.vectornav.com/resources/detail/vn-300-user-manual)

## Calculations and validity

Vehicle FRD is +X forward, +Y right and +Z down. Positive yaw turns right, and positive roll puts the right side down. NED is north/east/down. Use the measured rotation from the **configured** VN300 output frame into FRD. Read the existing reference-frame rotation and antenna offsets to avoid applying a rotation or position correction twice. Confirm where the INS reports velocity.

The analysis requires tracking mode 2, a GNSS fix, clear measurement error bits, position uncertainty ≤2 m and velocity uncertainty ≤0.30 m/s. Slip also requires yaw uncertainty >0 and ≤2° and longitudinal speed ≥5 m/s at the evaluation point. Steering and calibrated pots use the nearest recorded slot within 25 ms. This keeps gaps and does not calibrate transport delay. A lookup outside its calibrated domain yields no value.

| Quantity | Calculation and assumptions |
|---|---|
| CG acceleration and velocity | Rotate the body-frame inputs to FRD. For signed offsets from CG to the velocity and acceleration reference points, use `v_CG = v_ref − ω × r_vel` and `a_CG = a_ref − ω̇ × r_acc − ω × (ω × r_acc)`. Smooth using a centered ~0.15 s accelerometer window. Angular acceleration uses a centered ~0.10 s difference of locally averaged rates. Invalid INS windows do not contribute. |
| Lateral force and axle split | `Fy = m·ay_CG`, `Fyf = (Iz·ṙ + b·Fy)/(a+b)`, `Fyr = Fy − Fyf`, where a and b are CG-to-front/rear distances and ṙ is in rad/s². Front percentage is `100·Fyf/Fy` for same-direction axle forces at ≥0.25 g. The planar split assumes small steer and negligible longitudinal-force yaw moment. It is skipped above 0.15 g longitudinal acceleration. These are estimates of vehicle-body lateral components. Tire-frame forces at large steering angles require steer projection and longitudinal force. Banked tests require a road-frame projection and gravity term to estimate road-aligned tire force. |
| Sideslip and tire slip | `β = atan2(v_CG_y, v_CG_x)`. For a wheel or axle at CG-relative (x,y), use `u_i = u − r·y`, `v_i = v + r·x` and `α_i = δ_i − atan2(v_i,u_i)`. Positive δ is right. Report angles in degrees. Use an equivalent front road-wheel lookup for the axle and separate FL/FR lookups for individual tires. Zero rear steer requires a verified fixed rear axle. |
| Suspension | Convert sensor readings to damper mm, subtract static positions and apply the wheel-mm per damper-mm motion ratio. Extension is positive. Axle roll is `atan2((left_extension − right_extension)/1000, track_m)` in degrees. Damper velocity uses contiguous calibrated data ±0.05 s about each sample. Check effective span and linkage nonlinearity before comparing suspension roll to body attitude. |
| Roll gradient | Fit roll against lateral acceleration in g with an intercept. Use 0.5 s bins with ≥80% valid moving samples, mean lateral magnitude 0.25–1.80 g, mean longitudinal magnitude ≤0.15 g, peak longitudinal magnitude ≤0.35 g, lateral span ≤0.25 g and yaw-rate span ≤0.20 rad/s. Each slope needs five windows and 0.20 g of spread. Select steady corners by GPS and split by turn direction. Remove a verified constant road bank and static roll offset where applicable. A constant offset changes the intercept. Varying bank needs independent road attitude data. |

## i2 Pro workspace setup

1. Back up your existing workspace directory. Use **File → Save Workspace As** or create a new Circuit workspace named **SRT Vehicle Dynamics**. Start with the Oct 22 RUN001 skidpad or RUN004 autocross outing.
2. Use **Add → GPS Track** to inspect the driven path. Use **Tools → Track Editor → Generate Track → GPS** for a map. New binary logs and enriched copies supply the named GPS inputs. On original historical files, map `GPS Latitude` and `GPS Longitude` to `Gnss1PosLla_Latitude_deg` and `Gnss1PosLla_Longitude_deg` using **Tools → Channel Aliases** or the component's GPS settings. The fused alternatives are `Latitude_deg` and `Longitude_deg`. Calculate speed and course from `Gnss1VelNed_N_mps` and `Gnss1VelNed_E_mps` when working directly from unprocessed originals. Keep `Yaw_deg` as heading. Review the input units, axes and gravity treatment before assigning any OEM G-force aliases.
3. Start with time as the horizontal axis. Use the worksheet table below. For a native maths cross-check, enter the same setup constants and insert `SRT CG Lin Lat Accel` in g through the Expression Editor. Multiply by 9.80665 and the vehicle mass in kg for a new check channel in N. Compare with `SRT Total Lat Force Est` in the same time window. Repeat with the axle force and slip equations using the logged inputs and i2's approved functions. Match the filters, units and gates before comparing transient values.
4. Use i2's Maths import/export feature and share the clean workspace folder for layouts, aliases and constants. Keep the setup JSON beside the source dataset. Reopen the workspace on another team computer and select a local outing. Store real test logs and proprietary tire data in team-controlled storage.

[MoTeC i2 maths and project features](https://www.motec.com.au/products/I2) · [MoTeC GPS track names](https://website.motec.com.au/hessian/uploads/C127_User_Manual_da85a94ff5.pdf) · [MoTeC GPS Track instructions](https://device.report/m/3835b5efb87f703fdfd74d3460a90e8a0c34b05886d8c067eb295da8e457e7df.pdf) · [Monash Motorsport's shared maths and aliases](https://github.com/monashmotorsport/motec-i2-workspace)

| Worksheet | Components |
|---|---|
| Overview | GPS Track, speed, pitch/roll, yaw rate, steering command, sideslip and INS quality. Add a G-G scatter plot with linear lateral vs. longitudinal acceleration. |
| Roll | `SRT Sensor Roll` against the sensor-frame linear lateral g, or calibrated road-relative roll against CG lateral g. Add front/rear suspension roll. Compare left/right regressions and the measured target from a level test. |
| Force | Total, front and rear estimated lateral force, front share and yaw acceleration. Check the axle-force sum on a known steady corner. |
| Slip | Sideslip, front/rear axle slip, their difference and any calibrated individual channels. Overlay the original speed and steering to investigate offsets. |
| Tires | Front and rear axle force vs. their own axle slip angle. Fit the small-slip region for stiffness in N/deg under matched load, pressure, camber and temperature. Fit front-minus-rear slip vs. CG lateral g for a steady small-angle understeer gradient. Compare peak lateral g over repeatable sections. Combine predictions at the individual tire loads and cambers before comparing with an axle force. |
| Suspension | Four damper and wheel travel channels, damper velocity histograms and front/rear roll. Scatter travel and axle roll against lateral g. Verify calibration and suspension geometry first. |

## Validation with reference logs

Primary GNSS tracks show two adjacent closed circles plus an outside staging loop on the chosen skidpad runs. Oct 22 RUN004 and RUN005 repeat an autocross trace spanning roughly 183 m by 47 m. RUN005 lacks the Arduino steering group. Oct 22 RUN003 covers only part of the course. Oct 22 RUN002 is stationary despite its acceleration label.

| Reference | Moving >5 m/s | Moving and valid INS | Moving with usable steering | All three | Sensor roll screen |
|---|---:|---:|---:|---:|---|
| Sep 29 RUN006, skidpad | 143.9 s | 63.8 s | 6.0 s | 3.6 s | 3 left, 19 right windows |
| Oct 13 RUN002, skidpad | 57.4 s | 16.4 s | 34.8 s | 10.0 s | 1 right window |
| Oct 13 RUN003, skidpad | 72.5 s | 6.3 s | 49.0 s | 4.2 s | 2 left windows |
| **Oct 22 RUN001, skidpad** | **183.3 s** | **70.3 s** | **112.4 s** | **43.5 s** | 1 left, 25 right windows. Right diagnostic slope −1.62°/g. |
| **Oct 22 RUN004, autocross** | **247.8 s** | **136.1 s** | **156.1 s** | **85.3 s** | 14 left, 6 right windows. Diagnostic slopes −2.83°/g left and −2.18°/g right. |
| Oct 22 RUN002, stationary | 0 s | 0 s | 0 s | 0 s | No qualifying windows. |

The slopes use uncalibrated absolute attitude across broad screening windows. Course differences, unknown banking and sparse left-turn skidpad data prevent a validated car roll gradient. On the two primary runs, yaw rate and linear lateral acceleration agreed in sign on about 99% of moving tracked samples with absolute yaw rate over 0.30 rad/s. Near-straight median raw linear lateral acceleration was 0.025 g on skidpad and −0.002 g on autocross at absolute yaw rate under 0.05 rad/s. The stationary control's median pre-filter lateral acceleration was −0.0049 m/s². An independent synthetic case verified the nonzero lever-arm correction, axle-force sum, slip signs and invalid-input guards.

i2 Pro x64 1.1.6.904 was visible in the Windows VM. Guest input was unavailable from the Mac session. Native workspace creation, enriched LD opening, track rendering and maths comparison remain unverified. Test float64 position and NaN gaps in the target installation. The writer uses the repo's independent LD format. MoTeC offers a licensed External Data workflow through its official API if the target installation rejects an export. [MoTeC i2 API guide](https://website.motec.com.au/hessian/uploads/i2_API_User_Guide_330ed28c83.pdf)

## Inputs to request from Vehicle Dynamics

1. **For lateral force and roll.** Running mass with driver, four corner weights in the tested trim, wheelbase, VN300 mount points and axes, configured antenna offsets and INS velocity reference point. Get static attitude on a level pad, the team's target roll gradient and the selected course bank. Use CAD for nominal dimensions and check actual geometry and weight on the car.
2. **For force split and slip.** CG relative to the front axle, yaw inertia from measured data or a CAD mass model with driver and fuel, equivalent and individual road-wheel angles vs. steering command, static toe, and whether the rear is fixed. Collect a new run with binary yaw uncertainty after bench-verifying the sensor setup.
3. **For suspension and tire validation.** Front/rear track, four logged and calibrated pots, installed zero and motion ratio per corner, tire sizes/effective radii, and private TTC data or fitted curves. Record tire load, pressure, temperature and camber alongside the test.
