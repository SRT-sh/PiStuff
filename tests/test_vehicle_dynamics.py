import json
import math
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from app import BenchReplay
from motec_ld import GNSS1_MAP_FIELDS, LdCapture, motec_gps_fields, read_channels, unit_for
from vehicle_dynamics import (ANGULAR, CORE, G, LINEAR, UNLOADED_CORNER_WEIGHTS, VELOCITY, Dynamics,
                              LiveDynamics, STEERING, backfill_log, stage_recording)
from test_vn300_button_logger import ld_data, logger, make_binary_packet, observed


class DynamicsTests(unittest.TestCase):
    def test_live_roll_fit_and_force_use_contiguous_valid_samples(self):
        live = LiveDynamics({
            'sensor_to_vehicle_rotation': [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            'cg_to_accel_ref_m_frd': [0, 0, 0], 'mass_with_driver_kg': 200, 'road_bank_deg': 0,
        })
        row = dict.fromkeys(CORE, 0) | dict(zip(ANGULAR, (0, 0, .4)))
        row.update(InsStatus=774, Ins_PosU_m=.5, Ins_VelU_mps=.1, Vel_N_mps=12, Vel_E_mps=0)
        for i in range(701):
            lateral = .4 + .1 * min(6, i // 100)
            row.update(dict(zip(LINEAR, (0, lateral * G, 0))), Roll_deg=-2 * lateral, Pi_Elapsed_Time_s=i / 100)
            live.observe(row, {})
        snapshot = live.snapshot()
        values = snapshot['values']
        self.assertAlmostEqual(values['SRT Roll Fit Right'], -2, delta=.1)
        self.assertAlmostEqual(values['SRT Total Lat Force Est'], 200 * G)
        self.assertIsNone(values['SRT Roll Fit Left'])
        self.assertNotIn('SRT Total Lat Force Est', snapshot['warnings'])
        self.assertNotIn('SRT Roll Fit Right', snapshot['warnings'])
        self.assertIn('yaw inertia', snapshot['warnings']['SRT Front Lat Force Est']['reason'])
        self.assertEqual(snapshot['warnings']['SRT Front Lat Force Est']['tone'], 'danger')
        self.assertIn('FL suspension pot calibration', snapshot['warnings']['SRT F Suspension Roll']['reason'])
        # A sample-clock discontinuity clears both the motion filter and roll history.
        live.observe(row | {'Pi_Elapsed_Time_s': 8}, {})
        self.assertNotIn('SRT Total Lat Force Est', live.snapshot()['values'])
        self.assertIsNone(live.snapshot()['values']['SRT Roll Fit Right'])
        live.observe(row | {'Pi_Elapsed_Time_s': 8.05, 'Ins_PosU_m': 3.0}, {})
        warning = live.snapshot()['warnings']['SRT Total Lat Force Est']
        self.assertIn('position uncertainty', warning['reason'])
        self.assertEqual(warning['tone'], 'caution')
        row.pop('Ins_PosU_m')
        live.observe(row | {'Pi_Elapsed_Time_s': 8.10}, {})
        self.assertEqual(live.snapshot()['warnings']['SRT Total Lat Force Est'],
                         {'reason': 'Missing INS position uncertainty', 'tone': 'danger'})

    def test_unloaded_corner_weights_estimate_loaded_mass_without_using_empty_cg(self):
        geometry = {'wheelbase_m': 1.6, 'front_track_m': 1.2, 'rear_track_m': 1.2}
        weights = [weight * G for weight in (45, 50, 55, 60)]
        unloaded = {**geometry, UNLOADED_CORNER_WEIGHTS: weights}
        estimate = Dynamics(unloaded)
        self.assertAlmostEqual(estimate.mass, 312)
        self.assertIsNone(estimate.a)
        self.assertIsNone(estimate.cg_y)
        measured = Dynamics({**unloaded, 'mass_with_driver_kg': 280,
                             'cg_from_front_axle_center_m_frd': [-.85, .02, 0]})
        self.assertEqual(measured.mass, 280)
        self.assertEqual(measured.a, .85)
        legacy = Dynamics({**geometry, 'static_corner_weights_n_fl_fr_rl_rr': weights})
        self.assertAlmostEqual(legacy.mass, 210)
        self.assertAlmostEqual(legacy.a, 1.6 * 115 / 210)

    def test_gps_names_use_recent_primary_fix_and_horizontal_motion(self):
        fields = dict(zip(GNSS1_MAP_FIELDS, (4, 0.1, 604799.9, 35.123456789, -97.123456789, 3, 4)))
        gps = motec_gps_fields(fields)
        self.assertEqual(gps['GPS Latitude'], 35.123456789)
        self.assertEqual(gps['GPS Longitude'], -97.123456789)
        self.assertEqual(gps['GPS Speed'], 18)
        self.assertAlmostEqual(gps['GPS Heading'], 53.1301023542)
        fields['Time_GpsTow_s'] = 1
        self.assertTrue(all(math.isnan(value) for value in motec_gps_fields(fields).values()))
        fields.update(Time_GpsTow_s=0.1, Gnss1Fix=2)
        self.assertTrue(all(math.isnan(value) for value in motec_gps_fields(fields).values()))
        self.assertEqual(unit_for('Gnss1Dop_G'), '')
        self.assertEqual(unit_for('Gnss2Dop_V'), '')

    def test_calibrated_cg_corrections_force_balance_and_slip(self):
        cfg = {
            'sensor_to_vehicle_rotation': [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            'cg_to_accel_ref_m_frd': [0.2, 0.1, 0],
            'cg_to_vel_ref_m_frd': [0.2, 0.1, 0],
            'cg_from_front_axle_center_m_frd': [-0.9, 0, 0],
            'mass_with_driver_kg': 240,
            'wheelbase_m': 1.6,
            'yaw_inertia_kg_m2': 105,
            'rear_axle_fixed': True,
            'steering_command_to_axle_deg': [[-90, -15], [90, 15]],
        }
        row = {
            'InsStatus': 0x8306, 'Ins_PosU_m': 1, 'Ins_VelU_mps': 0.1, 'Attitude_YprU_Yaw_deg': 0.5,
            'Roll_deg': -2, 'Pitch_deg': 0, 'Yaw_deg': 90,
            'Ins_VelBody_X_mps': 9.95, 'Ins_VelBody_Y_mps': 0.4, 'Ins_VelBody_Z_mps': 0,
            STEERING[0]: 72, STEERING[1]: 0,
        }
        motion = ((-0.15, 4.175, 0), (0, 0, 0.5), (0, 0, 1))
        result = Dynamics(cfg).calculate(row, motion)
        self.assertAlmostEqual(result['SRT Total Lat Force Est'], 960)
        self.assertAlmostEqual(result['SRT Front Lat Force Est'], (105 + 0.7 * 960) / 1.6)
        self.assertAlmostEqual(result['SRT Front Lat Force Est'] + result['SRT Rear Lat Force Est'], 960)
        self.assertAlmostEqual(result['SRT Sideslip'], math.degrees(math.atan(0.03)))
        self.assertAlmostEqual(result['SRT Front Axle Slip'], 12 - math.degrees(math.atan(0.075)))
        self.assertAlmostEqual(result['SRT Rear Axle Slip'], -math.degrees(math.atan(-0.005)))
        self.assertNotIn('SRT Total Lat Force Est', Dynamics({}).calculate(row, motion))
        row['Attitude_YprU_Yaw_deg'] = math.nan
        self.assertNotIn('SRT Sideslip', Dynamics(cfg).calculate(row, motion))
        row['InsStatus'] = 0x8305
        self.assertNotIn('SRT Total Lat Force Est', Dynamics(cfg).calculate(row, motion))

    def test_optional_binary_uncertainty_does_not_shift_ins_fields(self):
        import struct

        basic = make_binary_packet()
        original = bytearray(basic[len(logger.VN300_BINARY_HEADER):-2])
        struct.pack_into('<H', original, 382, 0x306)
        payload = original[:382] + struct.pack('<fff', 0.5, 1.0, 1.5) + original[382:]
        message = logger.VN300_BINARY_YPRU_HEADER + payload
        packet = message + logger.vectornav_crc16(message[1:]).to_bytes(2, 'big')
        buffer = bytearray(packet[:16])
        self.assertEqual(logger.extract_vn300_binary_packets(buffer), ([], 0, 0))
        buffer.extend(packet[16:] + basic)
        self.assertEqual(logger.extract_vn300_binary_packets(buffer), ([packet, basic], 0, 0))
        fields = logger.parse_vn300_binary_packet(packet)
        self.assertEqual(fields['Attitude_YprU_Yaw_deg'], 0.5)
        self.assertEqual(fields['Attitude_YprU_Pitch_deg'], 1.0)
        self.assertEqual(fields['Attitude_YprU_Roll_deg'], 1.5)
        self.assertEqual(fields['InsStatus'], 0x306)
        self.assertNotIn('Attitude_YprU_Yaw_deg', logger.parse_vn300_binary_packet(basic))

    def test_ascii_ins_status_is_hexadecimal(self):
        line = '$VNINS,085067.971055,1896,0306,-036.677,+000.441,-000.241'
        self.assertEqual(logger.values_as_fields(logger.parse_ascii_line(line))['InsStatus'], 774)

    def test_live_finalization_and_historical_backfill_share_the_same_calculations(self):
        dynamics = Dynamics({
            'sensor_to_vehicle_rotation': [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            'cg_to_accel_ref_m_frd': [0, 0, 0], 'mass_with_driver_kg': 200,
            'road_bank_deg': 0,
        })
        with TemporaryDirectory() as directory:
            root = Path(directory)
            raw = LdCapture(root / 'historical.ld', datetime(2026, 10, 22, 9, 30))
            live = LdCapture(root / 'live.ld', raw.started_at)
            gps = dict(zip(GNSS1_MAP_FIELDS, (4, 1.1, 1, 35.123456789, -97.123456789, 10, 0)))
            for i in range(800):
                if i == 50:
                    continue  # Capture gap must invalidate nearby derived values.
                ay_g = 0.4 + i // 100 * 0.1
                row = (dict.fromkeys(CORE, 0) | gps | dict(zip(LINEAR, (0, ay_g * G, 0)))
                       | dict(zip(ANGULAR, (0, 0, 0.4))) | dict(zip(VELOCITY, (10, 0, 0))))
                row.update(InsStatus=774, Ins_PosU_m=0.5, Ins_VelU_mps=0.1, Roll_deg=-2 * ay_g,
                           Latitude_deg=gps['Gnss1PosLla_Latitude_deg'],
                           Longitude_deg=gps['Gnss1PosLla_Longitude_deg'],
                           Vel_N_mps=10, Vel_E_mps=0, Vel_D_mps=0, Speed_mph=22.37)
                raw.append('B', i / 100, row, hz=100)
                live.append('B', i / 100, row | motec_gps_fields(row), hz=100)
            for capture in (raw, live):
                capture.append('C', 0, {'Engine_Speed': 2000}, hz=100)
            raw.finish()
            expected_bytes = raw.path.read_bytes()
            report = {}
            live.finish(derive=lambda path, streams: stage_recording(path, streams, dynamics, report))
            self.assertIsNone(live.derived_error)
            self.assertEqual(report['status'], 'saved')
            upgraded = root / 'enriched.ld'
            self.assertEqual(backfill_log(raw.path, upgraded, dynamics)['status'], 'enriched')
            self.assertEqual(raw.path.read_bytes(), expected_bytes)
            live_data, upgraded_data = ld_data(live.path), ld_data(upgraded)
            self.assertEqual(live_data['Engine_Speed'], upgraded_data['Engine_Speed'])
            self.assertEqual(upgraded_data['GPS Longitude'][1][0], -97.123456789)
            self.assertTrue(math.isnan(live_data['SRT Total Lat Force Est'][1][50]))
            self.assertAlmostEqual(live_data['SRT Total Lat Force Est'][1][75], 200 * 0.4 * G, places=4)
            self.assertEqual(observed(live.path, 'SRT Total Lat Force Est'), observed(upgraded, 'SRT Total Lat Force Est'))
            self.assertEqual(observed(live.path, 'SRT Roll Fit Right'), observed(upgraded, 'SRT Roll Fit Right'))
            self.assertAlmostEqual(observed(upgraded, 'SRT Roll Fit Right')[0][1], -2, delta=0.012)

            with patch.object(logger, 'CONFIG_DIR', root):
                uncalibrated = BenchReplay(raw.path)
                diagnostic = uncalibrated.packet(2, True)['dynamics']
                self.assertAlmostEqual(diagnostic['values']['SRT Roll Fit Right'], -2, delta=0.012)
                self.assertIn('Calculated sensor-frame fit', diagnostic['roll_fit_labels']['SRT Roll Fit Right'])
                self.assertIn('loaded mass', diagnostic['warnings']['SRT Total Lat Force Est']['reason'])

                profile = {'parameters': {name: {'value': value, 'source': 'measured'} for name, value in {
                    'sensor_to_vehicle_rotation': [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                    'cg_to_accel_ref_m_frd': [0, 0, 0], 'mass_with_driver_kg': 240, 'road_bank_deg': 0,
                }.items()}}
                (root / 'vehicle_dynamics.json').write_text(json.dumps(profile))
                computed = BenchReplay(raw.path).packet(0.75, True)['dynamics']
                self.assertAlmostEqual(computed['values']['SRT Total Lat Force Est'], 240 * 0.4 * G, places=4)
                self.assertEqual(computed['roll_fit_labels']['SRT Roll Fit Right'], 'Calculated road-relative fit')
                recorded = BenchReplay(upgraded).packet(0.75, True)['dynamics']
                self.assertAlmostEqual(recorded['values']['SRT Total Lat Force Est'], 200 * 0.4 * G, places=4)
                self.assertEqual(recorded['roll_fit_labels']['SRT Roll Fit Right'], 'Recorded road-relative fit')

    def test_replay_can_calculate_suspension_roll_without_imu(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            capture = LdCapture(root / 'suspension.ld', datetime(2026, 10, 22, 9, 30))
            for index in range(10):
                capture.append('C', index / 20, {'Speed_mph': 20, 'FrontLeftPot': 2, 'FrontRightPot': 1}, hz=20,
                               units={'Speed_mph': 'mph', 'FrontLeftPot': 'V', 'FrontRightPot': 'V'})
            capture.finish()
            pots = {side: {'channel': name, 'unit': 'V', 'raw_to_damper_mm': [[0, 0], [5, 50]],
                           'wheel_mm_per_damper_mm': 1, 'static_damper_mm': 0}
                    for side, name in (('FL', 'FrontLeftPot'), ('FR', 'FrontRightPot'))}
            profile = {'parameters': {name: {'value': value, 'source': 'measured'} for name, value in
                                      {'front_track_m': 1, 'suspension_pots': pots}.items()}}
            (root / 'vehicle_dynamics.json').write_text(json.dumps(profile))
            with patch.object(logger, 'CONFIG_DIR', root):
                result = BenchReplay(capture.path).packet(0.25, True)['dynamics']
            self.assertAlmostEqual(result['values']['SRT F Suspension Roll'], math.degrees(math.atan(0.01)))
            self.assertEqual(result['warnings']['SRT Roll Fit Right']['reason'], 'Missing VN-300 attitude for roll fit')
            self.assertIn('rear track width', result['warnings']['SRT R Suspension Roll']['reason'])

    def test_derived_failure_falls_back_to_raw_ld(self):
        with TemporaryDirectory() as directory:
            capture = LdCapture(Path(directory) / 'run.ld', datetime.now())
            capture.append('C', 0, {'Engine_Speed': 2000})

            def fail(*_):
                raise RuntimeError('test computation failure')

            capture.finish(derive=fail)
            self.assertIn('test computation failure', capture.derived_error)
            self.assertEqual([channel.name for channel in read_channels(capture.path)], ['Engine_Speed'])


if __name__ == '__main__':
    unittest.main()
