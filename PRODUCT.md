# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Sooner Racing Team engineers use the console on laptops and tablets over the car's Wi-Fi during FSAE testing and competition. They check signals and storage, record runs, retrieve logs, and inspect data between runs. The offline viewer and converter support engineers working away from the car.

## Product purpose

Open the Pi at Live telemetry. From there the crew can check acquisition and recording, then move to Track for lap timing and run metadata, Sensors for individual channels, or Sessions for recorded data. Timeline, Analysis and Models support post-run work. Setup holds device, CAN, gate and calibration settings.

## Capabilities and constraints

- The Pi receives VN300, CAN, steering, airspeed and mass-flow data when configured. The interfaces report the device and sample states available from the logger.
- Download modern recordings as MoTeC `.ld` or packages with raw files and metadata. Import older files, inspect CSVs locally, and convert CSVs to `.ld` with the standalone tools.
- The console and standalone tools operate offline. The field UI must remain legible outdoors without adding load to data acquisition or changing vehicle-control behavior.
