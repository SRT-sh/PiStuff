"""Vehicle dynamics for new Pi recordings and historical i2 Pro logs."""

import argparse
from array import array
from collections import deque
from contextlib import ExitStack
from datetime import datetime
from itertools import chain, count, repeat, zip_longest
import json
import math
import os
from pathlib import Path
import shutil
from statistics import fmean, median
from tempfile import TemporaryDirectory

from motec_ld import (
    GNSS1_MAP_FIELDS, GPS_UNITS, CaptureStream, LdCapture, NAN, decode_ld_text, ins_tracking,
    copy_with_derived_channels, motec_gps_fields, navigation_channels, read_channels,
    read_ld_header, read_ld_run_metadata,
)

G = 9.80665
# Formula SAE 95th-percentile male anthropometric reference, FSAE Rules95th_2016.
REFERENCE_DRIVER_MASS_KG = 102.0
UNLOADED_CORNER_WEIGHTS = 'static_corner_weights_without_driver_n_fl_fr_rl_rr'
MIN_SLIP_SPEED = 5.0
MAX_POS_U = 2.0
MAX_VEL_U = 0.30
MAX_YAW_U = 2.0
AXES = 'XYZ'
LINEAR = tuple(f'Attitude_LinBodyAcc_{axis}_mps2' for axis in AXES)
ANGULAR = tuple(f'Common_AngularRate_{axis}_rps' for axis in AXES)
VELOCITY = tuple(f'Ins_VelBody_{axis}_mps' for axis in AXES)
STEERING = ('Steering_Angle_deg', 'Steering_Outside_Calibration')
CORNERS = ('FL', 'FR', 'RL', 'RR')
CORE = ('InsStatus', 'Ins_PosU_m', 'Ins_VelU_mps', 'Roll_deg', 'Pitch_deg', 'Yaw_deg',
        'Attitude_YprU_Yaw_deg', *LINEAR, *ANGULAR, *VELOCITY)
REQUIRED = frozenset(CORE) - {'Attitude_YprU_Yaw_deg'}
MOTION_INPUTS = ('Vel_N_mps', 'Vel_E_mps', *CORE)


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def vector(value, n):
    return isinstance(value, (tuple, list)) and len(value) == n and all(map(finite, value))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    x, y, z = a
    u, v, w = b
    return y * w - z * v, z * u - x * w, x * v - y * u


def rotate(rotation, value):
    return tuple(dot(axis, value) for axis in rotation)


def subtract(a, b):
    return tuple(x - y for x, y in zip(a, b))


def load_parameters(path):
    if path is None:
        return {}
    return profile_parameters(json.loads(path.read_text(encoding='utf-8')))


def profile_parameters(profile):
    if not isinstance(profile, dict) or not isinstance(profile.get('parameters'), dict):
        raise ValueError('Vehicle profile needs a parameters object')
    parameters = {}
    for name, parameter in profile['parameters'].items():
        if not isinstance(parameter, dict):
            raise ValueError(f'{name}: parameter needs a value and source')
        value, source = parameter['value'], parameter['source']
        if source not in ('unknown', 'measured', 'estimated', 'calculated'):
            raise ValueError(f'{name}: invalid parameter source')
        if (source == 'unknown') != (value is None):
            raise ValueError(f'{name}: use a null value with source unknown')
        if value is not None:
            parameters[name] = value
    return parameters


def parameter(parameters, name, check):
    value = parameters.get(name)
    if value is not None and not check(value):
        raise ValueError(f'{name}: invalid value')
    return value


def positive(value):
    return finite(value) and value > 0


def rotation_ok(matrix):
    if not isinstance(matrix, list) or len(matrix) != 3 or not all(vector(row, 3) for row in matrix):
        return False
    return (
        all(abs(dot(row, col) - (i == j)) < 1e-5
            for i, row in enumerate(matrix) for j, col in enumerate(matrix))
        and abs(dot(matrix[0], cross(matrix[1], matrix[2])) - 1) < 1e-5
    )


def lookup_ok(table):
    return (isinstance(table, list) and len(table) >= 2 and all(vector(point, 2) for point in table)
            and all(a[0] < b[0] for a, b in zip(table, table[1:])))


def interpolate(table, x):
    if table is None or not finite(x):
        return NAN
    for (a, y), (b, z) in zip(table, table[1:]):
        if a <= x <= b:
            return y + (z - y) * (x - a) / (b - a)
    return NAN


def solution_ok(row):
    return (
        ins_tracking(row['InsStatus'])
        and 0 < row['Ins_PosU_m'] <= MAX_POS_U
        and 0 < row['Ins_VelU_mps'] <= MAX_VEL_U
    )


def warning(reason, tone='danger'):
    return {'reason': reason, 'tone': tone}


def ins_warning(row, received):
    if 'InsStatus' not in received:
        return warning('Missing INS status')
    if not ins_tracking(row['InsStatus']):
        return warning('Low INS tracking quality', 'caution')
    for key, label, limit, unit in (('Ins_PosU_m', 'position', MAX_POS_U, 'm'),
                                   ('Ins_VelU_mps', 'velocity', MAX_VEL_U, 'm/s')):
        if key not in received:
            return warning(f'Missing INS {label} uncertainty')
        if row[key] > limit:
            return warning(f'INS {label} uncertainty >{limit:g} {unit}', 'caution')
        if not row[key] > 0:
            return warning(f'Invalid INS {label} uncertainty', 'caution')


def body_roll(rotation, pitch_deg, roll_deg):
    pitch, roll = map(math.radians, (pitch_deg, roll_deg))
    # Down axis of NED expressed in the VN300 output frame, then in vehicle FRD.
    down = (-math.sin(pitch), math.cos(pitch) * math.sin(roll), math.cos(pitch) * math.cos(roll))
    _, y, z = rotate(rotation, down)
    return math.degrees(math.atan2(y, z))


def axle_forces(mass, ay, yaw_inertia, yaw_accel, a, b):
    total = mass * ay
    front = (yaw_inertia * yaw_accel + b * total) / (a + b)
    return total, front, total - front


def slip_angle(velocity, yaw_rate, x, y, steer_deg=0):
    u, v = velocity[0] - yaw_rate * y, velocity[1] + yaw_rate * x
    if u < MIN_SLIP_SPEED:
        return NAN
    return steer_deg - math.degrees(math.atan2(v, u))


def slope(points):
    if len(points) < 3:
        return None
    x, y = map(fmean, zip(*points))
    variance = sum((a - x) ** 2 for a, _ in points)
    if variance == 0:
        return None
    return sum((a - x) * (b - y) for a, b in points) / variance


def steady_roll_sample(points, expected):
    if len(points) < 0.8 * expected:
        return None
    lateral, longitudinal, yaw, roll = zip(*points)
    ay = fmean(lateral)
    if (0.25 <= abs(ay) <= 1.8 and abs(fmean(longitudinal)) <= 0.15
            and max(map(abs, longitudinal)) <= 0.35 and max(lateral) - min(lateral) <= 0.25
            and max(yaw) - min(yaw) <= 0.20):
        return ay, fmean(roll)


def roll_slope(points):
    xs = [x for x, _ in points]
    span = max(xs) - min(xs) if xs else 0
    return span, slope(points) if len(points) >= 5 and span >= 0.2 else None


def centered_windows(samples, radius):
    size = 2 * radius + 1
    window = deque(maxlen=size)
    for sample in chain(repeat(None, radius), samples, repeat(None, radius)):
        window.append(sample)
        if len(window) == size:
            yield window


def motion_samples(rows, hz):
    """Pair each row with a contiguous centered motion estimate, using bounded lookahead."""
    half_step = max(1, round(0.05 * hz))
    half_average = max(1, round(0.025 * hz))
    radius = half_step + half_average
    span = 2 * half_step / hz
    samples = ((row, solution_ok(row)) for row in rows)
    for window in centered_windows(samples, radius):
        row = window[radius][0]
        if not all(sample and sample[1] for sample in window):
            yield row, None
            continue
        valid = [sample for sample, _ in window]
        middle = valid[half_step:-half_step]
        first = valid[:2 * half_average + 1]
        last = valid[-2 * half_average - 1:]
        angular = tuple(fmean(row[k] for row in middle) for k in ANGULAR)
        linear = tuple(fmean(row[k] for row in valid) for k in LINEAR)
        angular_accel = tuple(
            (fmean(row[k] for row in last) - fmean(row[k] for row in first)) / span for k in ANGULAR
        )
        yield row, (linear, angular, angular_accel) if all(map(finite, (*linear, *angular, *angular_accel))) else None


def suspension_settings(parameters):
    pots = parameters.get('suspension_pots', {})
    if not isinstance(pots, dict) or set(pots).difference(CORNERS):
        raise ValueError('suspension_pots: specify a mapping by FL, FR, RL or RR')
    for corner, pot in pots.items():
        if not (isinstance(pot, dict) and lookup_ok(pot.get('raw_to_damper_mm')) and positive(pot.get('wheel_mm_per_damper_mm'))
                and finite(pot.get('static_damper_mm')) and isinstance(pot.get('channel'), str)
                and isinstance(pot.get('unit'), str)):
            raise ValueError(f'{corner}: invalid suspension calibration')
    return pots


def aligned_signal(values, rate, output_rate, pot=None):
    if pot is not None:
        radius = max(1, round(rate * 0.05))
        table = pot['raw_to_damper_mm']
        samples = ((value, interpolate(table, value)) for value in values)

        def with_derivative():
            for window in centered_windows(samples, radius):
                velocity = NAN
                if all(sample is not None and finite(sample[1]) for sample in window):
                    velocity = (window[-1][1] - window[0][1]) * rate / (2 * radius)
                yield window[radius][0], velocity

        source = with_derivative()
    else:
        source = ((value, NAN) for value in values)

    index, value, velocity = -1, NAN, NAN
    for slot in count():
        nearest = math.floor(slot * rate / output_rate + 0.5)
        while index < nearest:
            value, velocity = next(source, (NAN, NAN))
            index += 1
        if abs(nearest / rate - slot / output_rate) > 0.025:
            yield NAN, NAN
        elif math.floor(nearest * output_rate / rate + 0.5) == slot:
            yield value, velocity
        else:
            yield value, NAN


def merge_signals(rows, signals, pots):
    names = tuple(signals)
    for row, *samples in zip(rows, *(signals[name] for name in names)):
        for name, (value, velocity) in zip(names, samples):
            row[name] = value
            if name in pots:
                row[name + '_velocity'] = velocity
        yield row


def ld_auxiliary_channels(channels, pots, *, allow_generic_steering=False):
    signal_sources = {}
    for name in STEERING:
        matches = [c for c in channels if c.name == name and c.source == 'Steering / airspeed' and c.count]
        if not matches and allow_generic_steering:
            matches = [c for c in channels if c.name == name and c.source == 'MoTeC LD' and c.count]
        if len(matches) == 1:
            signal_sources[name] = matches[0]
    for corner, pot in pots.items():
        matches = [c for c in channels if c.name == pot['channel'] and c.unit == pot['unit']]
        if len(matches) == 1:
            signal_sources[corner] = matches[0]
    return signal_sources


def ld_rows(channels, pots, stream):
    nav = navigation_channels(channels)
    if not REQUIRED.issubset(nav):
        return None, None
    hz = nav['Latitude_deg'].hz
    signal_sources = ld_auxiliary_channels(channels, pots)

    names = (*MOTION_INPUTS, *GNSS1_MAP_FIELDS)
    selected = [name for name in names if name in nav]
    samples = zip_longest(*(nav[name].values(stream) for name in selected), fillvalue=NAN)
    rows = (dict.fromkeys(names, NAN) | dict(zip(selected, values)) for values in samples)
    signals = {name: aligned_signal(channel.values(stream), channel.hz, hz, pots.get(name))
               for name, channel in signal_sources.items()}
    return merge_signals(rows, signals, pots), hz


def load_run(path, parameters):
    channels = read_channels(path)
    with path.open('rb') as stream:
        rows, hz = ld_rows(channels, suspension_settings(parameters), stream)
        if rows is None:
            raise ValueError(f'{path.name}: full VN300 binary INS channels are required')
        return list(rows), hz


class Dynamics:
    def __init__(self, params):
        self.rotation = parameter(params, 'sensor_to_vehicle_rotation', rotation_ok)
        self.accel_ref = parameter(params, 'cg_to_accel_ref_m_frd', lambda v: vector(v, 3))
        self.vel_ref = parameter(params, 'cg_to_vel_ref_m_frd', lambda v: vector(v, 3))
        def corner_weights_ok(value):
            return vector(value, 4) and all(map(positive, value))

        unloaded = parameter(params, UNLOADED_CORNER_WEIGHTS, corner_weights_ok)
        loaded = parameter(params, 'static_corner_weights_n_fl_fr_rl_rr', corner_weights_ok)
        front_fraction = parameter(params, 'static_front_weight_fraction', lambda f: finite(f) and 0 < f < 1)
        self.mass = parameter(params, 'mass_with_driver_kg', positive)
        self.inertia = parameter(params, 'yaw_inertia_kg_m2', positive)
        self.wheelbase = parameter(params, 'wheelbase_m', positive)
        cg = parameter(params, 'cg_from_front_axle_center_m_frd', lambda v: vector(v, 3))
        self.front_track = parameter(params, 'front_track_m', positive)
        self.rear_track = parameter(params, 'rear_track_m', positive)
        self.cg_y = cg[1] if cg is not None else None
        if unloaded is not None and self.mass is None:
            self.mass = sum(unloaded) / G + REFERENCE_DRIVER_MASS_KG
        if loaded is not None and unloaded is None:
            total = sum(loaded)
            if self.mass is None:
                self.mass = total / G
            if front_fraction is None:
                front_fraction = sum(loaded[:2]) / total
            if self.cg_y is None and self.front_track is not None and self.rear_track is not None:
                fl, fr, rl, rr = loaded
                self.cg_y = ((fr - fl) * self.front_track + (rr - rl) * self.rear_track) / (2 * total)
        self.a = None
        if self.wheelbase is not None:
            if cg is not None:
                self.a = -cg[0]
            elif front_fraction is not None:
                self.a = self.wheelbase * (1 - front_fraction)
        if self.a is not None and not 0 < self.a < self.wheelbase:
            raise ValueError('CG must be between the axles in the planar model')
        self.b = self.wheelbase - self.a if self.a is not None else None
        self.steer = {
            end: parameter(params, f'steering_command_to_{end}_deg', lookup_ok) for end in ('axle', 'fl', 'fr')
        }
        self.fixed_rear = parameter(params, 'rear_axle_fixed', lambda v: type(v) is bool)
        self.pots = suspension_settings(params)
        self.target = parameter(params, 'target_roll_gradient_deg_per_g', positive)
        self.road_bank = parameter(params, 'road_bank_deg', finite)
        self.static_roll = parameter(params, 'static_body_roll_deg', finite)

    def calculate(self, row, motion, *, include_gps=True):
        result = motec_gps_fields(row) if include_gps else {}
        self.suspension(row, result)
        result['SRT INS Quality Valid'] = int(solution_ok(row)) if finite(row['InsStatus']) else NAN
        if not solution_ok(row):
            return result
        command = row.get(STEERING[0], NAN) if row.get(STEERING[1]) == 0 else NAN
        result.update({
            'SRT Steer Command': command,
            'SRT Sensor Roll': row['Roll_deg'],
            'SRT Sensor Pitch': row['Pitch_deg'],
            'SRT INS Heading': row['Yaw_deg'],
        })
        if motion is None:
            return result
        linear, angular, angular_accel = motion
        result.update({
            'SRT Sensor Lin Lat Accel': linear[1] / G,
            'SRT Sensor Lin Long Accel': linear[0] / G,
            'SRT Sensor Yaw Rate': math.degrees(angular[2]),
        })
        if self.rotation is None:
            return result
        accel, omega, omega_dot = (rotate(self.rotation, v) for v in motion)
        r = omega[2]
        result.update({
            'SRT Body Roll': body_roll(self.rotation, row['Pitch_deg'], row['Roll_deg']),
            'SRT Body Lin Lat Accel': accel[1] / G,
            'SRT Body Lin Long Accel': accel[0] / G,
            'SRT Yaw Rate': math.degrees(r),
            'SRT Yaw Accel': math.degrees(omega_dot[2]),
        })
        if self.road_bank is not None:
            result['SRT Road Relative Body Roll'] = result['SRT Body Roll'] - self.road_bank - (self.static_roll or 0)
        if self.accel_ref is not None:
            cg_accel = subtract(subtract(accel, cross(omega_dot, self.accel_ref)),
                                cross(omega, cross(omega, self.accel_ref)))
            self.forces(result, cg_accel, omega_dot[2])
        if self.vel_ref is not None and 0 < row['Attitude_YprU_Yaw_deg'] <= MAX_YAW_U:
            velocity = subtract(rotate(self.rotation, tuple(row[k] for k in VELOCITY)), cross(omega, self.vel_ref))
            self.slip(result, velocity, r, command)
        return result

    def forces(self, result, accel, yaw_accel):
        ax, ay, _ = accel
        result.update({'SRT CG Lin Lat Accel': ay / G, 'SRT CG Lin Long Accel': ax / G})
        if self.mass is None:
            return
        total = self.mass * ay
        result['SRT Total Lat Force Est'] = total
        if self.a is None or self.inertia is None or abs(ax) > 0.15 * G:
            return
        _, front, rear = axle_forces(self.mass, ay, self.inertia, yaw_accel, self.a, self.b)
        result.update({'SRT Front Lat Force Est': front, 'SRT Rear Lat Force Est': rear})
        if abs(ay) >= 0.25 * G and front * rear > 0:
            result['SRT Front Lat Force Pct'] = 100 * front / total

    def slip(self, result, velocity, r, command):
        if not all(map(finite, velocity)) or velocity[0] < MIN_SLIP_SPEED:
            return
        result['SRT Sideslip'] = math.degrees(math.atan2(velocity[1], velocity[0]))
        if self.a is None or self.cg_y is None:
            return
        angle = interpolate(self.steer['axle'], command)
        result['SRT Front Axle Slip'] = slip_angle(velocity, r, self.a, -self.cg_y, angle)
        if self.fixed_rear is True:
            rear = slip_angle(velocity, r, -self.b, -self.cg_y)
            result['SRT Rear Axle Slip'] = rear
            result['SRT Axle Slip Diff'] = result['SRT Front Axle Slip'] - rear
        for end, x, track in (('F', self.a, self.front_track), ('R', -self.b, self.rear_track)):
            if track is None or (end == 'R' and self.fixed_rear is not True):
                continue
            for side, y in (('L', -track / 2), ('R', track / 2)):
                steer = interpolate(self.steer[(end + side).lower()], command) if end == 'F' else 0
                result[f'SRT {end}{side} Slip'] = slip_angle(velocity, r, x, y - self.cg_y, steer)

    def suspension(self, row, result):
        travel = {}
        for corner, pot in self.pots.items():
            damper = interpolate(pot['raw_to_damper_mm'], row.get(corner, NAN)) - pot['static_damper_mm']
            travel[corner] = damper * pot['wheel_mm_per_damper_mm']
            result.update({f'SRT {corner} Damper Travel': damper, f'SRT {corner} Wheel Travel': travel[corner]})
            result[f'SRT {corner} Damper Velocity'] = row.get(corner + '_velocity', NAN)
        for end, track in (('F', self.front_track), ('R', self.rear_track)):
            if track is not None:
                diff = travel.get(end + 'L', NAN) - travel.get(end + 'R', NAN)
                result[f'SRT {end} Suspension Roll'] = math.degrees(math.atan2(diff / 1000, track))


    def warnings(self, row, received, motion_ready, values):
        c = self
        if row is None:
            return {}

        def missing(*checks):
            labels = [label for absent, label in checks if absent]
            if labels:
                return warning('Missing vehicle info · ' + ', '.join(labels))

        motion = ins_warning(row, received)
        if motion is None and not motion_ready:
            if any(k not in received for k in (*LINEAR, *ANGULAR)):
                motion = warning('Missing VN-300 acceleration or gyro data')
            elif any(not finite(row[k]) for k in (*LINEAR, *ANGULAR)):
                motion = warning('Invalid VN-300 motion sample', 'caution')
            else:
                motion = warning('Need continuous motion samples', 'caution')
        rotation = c.rotation is None, 'VN-300 mounting rotation'
        force_inputs = (rotation, (c.accel_ref is None, 'CG-to-accelerometer offset'),
                        (c.mass is None, 'loaded mass or 4 corner weights'))
        geometry = ((c.wheelbase is None, 'wheelbase'), (c.a is None and c.wheelbase is not None, 'CG with driver'))
        force = missing(*force_inputs) or motion
        axle_force = missing(*force_inputs, *geometry, (c.inertia is None, 'yaw inertia')) or motion
        if axle_force is None:
            axle_force = warning('Longitudinal accel exceeds ±0.15 g', 'caution')

        slip_inputs = (rotation, (c.vel_ref is None, 'CG-to-INS velocity offset'))
        slip_blocker = None
        if 'Attitude_YprU_Yaw_deg' not in received:
            slip_blocker = warning('Missing VN-300 yaw uncertainty')
        elif any(k not in received for k in VELOCITY):
            slip_blocker = warning('Missing VN-300 body velocity')
        slip = slip_blocker or missing(*slip_inputs) or motion
        if slip is None and not 0 < row['Attitude_YprU_Yaw_deg'] <= MAX_YAW_U:
            slip = warning(f'Yaw uncertainty outside 0–{MAX_YAW_U:g}°', 'caution')
        if slip is None and not all(finite(row[k]) for k in VELOCITY):
            slip = warning('Invalid VN-300 body velocity', 'caution')
        if slip is None and not finite(values.get('SRT Sideslip')):
            slip = warning(f'CG forward speed <{MIN_SLIP_SPEED:g} m/s', 'caution')

        slip_geometry = ((c.wheelbase is None, 'wheelbase'), (c.a is None or c.cg_y is None, 'CG with driver'))
        front_slip = slip_blocker or missing(*slip_inputs, *slip_geometry,
                                            (c.steer['axle'] is None, 'front steering calibration')) or slip
        if front_slip is None and row.get(STEERING[1]) != 0:
            front_slip = warning('Missing steering calibration flag' if STEERING[1] not in row else
                                 'Missing aligned steering sample')
        if front_slip is None and not finite(interpolate(c.steer['axle'], row.get(STEERING[0], NAN))):
            front_slip = warning('Steering outside calibration', 'caution')
        front_slip = front_slip or warning(f'Front axle forward speed <{MIN_SLIP_SPEED:g} m/s', 'caution')
        rear_slip = slip_blocker or missing(*slip_inputs, *slip_geometry,
                                           (c.fixed_rear is None, 'fixed rear axle confirmation')) or slip
        if rear_slip is None:
            rear_slip = warning('Requires fixed rear axle' if not c.fixed_rear else
                                 f'Rear axle forward speed <{MIN_SLIP_SPEED:g} m/s', 'caution')

        def suspension(end, track, side):
            corners = [end + suffix for suffix in ('L', 'R')]
            config = missing((track is None, f'{side} track width'),
                             *((corner not in c.pots, f'{corner} suspension pot calibration') for corner in corners))
            if config:
                return config
            unavailable = [corner for corner in corners if corner not in row]
            if unavailable:
                return warning(f'Missing {"/".join(unavailable)} suspension CAN samples')
            outside = [corner for corner in corners if not finite(interpolate(c.pots[corner]['raw_to_damper_mm'], row[corner]))]
            if outside:
                return warning(f'Invalid {"/".join(outside)} suspension readings', 'caution')

        diagnostics = {
            'SRT Total Lat Force Est': force,
            'SRT Front Lat Force Est': axle_force,
            'SRT Rear Lat Force Est': axle_force,
            'SRT Sideslip': slip,
            'SRT Front Axle Slip': front_slip,
            'SRT Rear Axle Slip': rear_slip,
            'SRT F Suspension Roll': suspension('F', c.front_track, 'front'),
            'SRT R Suspension Roll': suspension('R', c.rear_track, 'rear'),
        }
        for side in ('Left', 'Right'):
            diagnostics[f'SRT Roll Fit {side}'] = motion or warning(
                f'Need 5 steady {side.lower()} samples across 0.20 g', 'caution')
        return {key: value for key, value in diagnostics.items() if value and not finite(values.get(key))}

class RollFits:
    def __init__(self, hz, dynamics, windows=()):
        self.hz = hz
        self.windows = windows
        self.window_size = max(1, round(hz * 0.5))
        self.calibrated = dynamics.rotation is not None
        self.road_relative = self.calibrated and dynamics.road_bank is not None
        self.target = dynamics.target
        self.frame = 'Body' if self.calibrated else 'Sensor'
        self.roll_channel = f'SRT {self.frame} Roll'
        if self.road_relative:
            self.roll_channel = 'SRT Road Relative Body Roll'
        self.window = []
        self.batches = {'left': [], 'right': [], 'both': []}

    def observe(self, index, row, motion, result):
        speed = math.hypot(row['Vel_N_mps'], row['Vel_E_mps'])
        if motion is not None and speed > MIN_SLIP_SPEED:
            ay = result.get('SRT CG Lin Lat Accel', result.get(f'SRT {self.frame} Lin Lat Accel', NAN))
            ax = result.get('SRT CG Lin Long Accel', result.get(f'SRT {self.frame} Lin Long Accel', NAN))
            yaw = math.radians(result['SRT Yaw Rate']) if self.calibrated else motion[1][2]
            roll = result.get(self.roll_channel, NAN)
            if all(map(finite, (ay, ax, yaw, roll))):
                self.window.append((ay, ax, yaw, roll))
        end = index + 1
        if end % self.window_size:
            return
        points, self.window = self.window, []
        start = (end - self.window_size) / self.hz
        if self.windows and not any(a <= start and end / self.hz <= b for a, b in self.windows):
            return
        point = steady_roll_sample(points, self.window_size)
        if point is not None:
            self.batches['right' if point[0] > 0 else 'left'].append(point)
            self.batches['both'].append(point)

    def summary(self):
        fits = {}
        for side, points in self.batches.items():
            span, fitted = roll_slope(points)
            fits[side] = {
                'windows': len(points), 'span_g': span, 'slope_deg_per_g': fitted,
                'magnitude_minus_target_deg_per_g': abs(fitted) - self.target
                if fitted is not None and self.road_relative and self.target is not None else None,
            }
        return {'roll_channel': self.roll_channel, 'target_roll_gradient_deg_per_g': self.target, 'roll_fit': fits}


TRACK_DYNAMICS_CHANNELS = (
    'SRT INS Quality Valid', 'SRT CG Lin Lat Accel', 'SRT CG Lin Long Accel',
    'SRT Body Lin Lat Accel', 'SRT Body Lin Long Accel',
    'SRT Road Relative Body Roll', 'SRT Body Roll',
    'SRT Total Lat Force Est', 'SRT Front Lat Force Est', 'SRT Rear Lat Force Est',
    'SRT Sideslip', 'SRT Front Axle Slip', 'SRT Rear Axle Slip',
    'SRT F Suspension Roll', 'SRT R Suspension Roll',
    'SRT Roll Fit Left', 'SRT Roll Fit Right',
    'SRT Sensor Roll Fit Left', 'SRT Sensor Roll Fit Right',
)


class ReplayDynamics:
    """Analyze recorded samples once so all replay positions, including seeks, are reproducible."""

    def __init__(self, channels, stream, calibration, frame_count, frame_hz):
        self.calibration = calibration
        groups = {}
        for channel in channels:
            if channel.count and channel.name in MOTION_INPUTS and (
                    channel.source.startswith('VN300') or channel.source == 'MoTeC LD'):
                groups.setdefault((channel.source, channel.hz), {})[channel.name] = channel
        coherent = navigation_channels(channels)
        nav = max(chain(({name: channel for name, channel in coherent.items()
                          if name in MOTION_INPUTS and channel.count},), groups.values()), key=len)
        auxiliary = ld_auxiliary_channels(channels, calibration.pots, allow_generic_steering=True)
        aux = {name: channel for name, channel in auxiliary.items() if channel.count}
        sources = nav | aux
        self.raw = {name: array('d') for name in sources}
        self.derived = {}
        self.motion_ready = bytearray()
        self.fit_values = {}
        self.fit_blocker = None
        self.has_motion_windows = False
        if not sources:
            return

        hz = next(iter(nav.values())).hz if nav else frame_hz
        limit = min((frame_count * hz + frame_hz - 1) // frame_hz,
                    max((channel.count * hz + channel.hz - 1) // channel.hz for channel in sources.values()))
        readers = {name: channel.values(stream) for name, channel in nav.items()}
        for name, channel in aux.items():
            readers[name] = (value for value, _ in aligned_signal(channel.values(stream), channel.hz, hz))
        defaults = dict.fromkeys(MOTION_INPUTS, NAN)
        rows = (defaults | {name: next(reader, NAN) for name, reader in readers.items()} for _ in range(limit))
        can_filter = all(name in nav for name in ('InsStatus', 'Ins_PosU_m', 'Ins_VelU_mps', *LINEAR, *ANGULAR))
        samples = motion_samples(rows, hz) if can_filter else ((row, None) for row in rows)
        fits = RollFits(hz, calibration)
        moving = attitude = False
        frame = 0
        for index, (row, motion) in enumerate(samples):
            result = calibration.calculate(row, motion, include_gps=False)
            fits.observe(index, row, motion, result)
            self.has_motion_windows |= motion is not None
            moving |= math.hypot(row['Vel_N_mps'], row['Vel_E_mps']) > MIN_SLIP_SPEED
            attitude |= finite(result.get(fits.roll_channel))
            while frame < frame_count and frame * hz // frame_hz == index:
                for name, series in self.raw.items():
                    series.append(row[name])
                self.motion_ready.append(motion is not None)
                for name, series in self.derived.items():
                    series.append(result.get(name, NAN))
                for name in TRACK_DYNAMICS_CHANNELS:
                    if name not in self.derived and finite(value := result.get(name)):
                        series = self.derived[name] = array('d', [NAN]) * frame
                        series.append(value)
                frame += 1

        self.fit_values = {side.title(): fit['slope_deg_per_g'] for side, fit in fits.summary()['roll_fit'].items()
                           if side != 'both' and fit['slope_deg_per_g'] is not None}
        self.fit_label = ('Calculated road-relative fit' if fits.road_relative else
                          'Calculated body-frame fit · Road bank unknown' if fits.calibrated else
                          'Calculated sensor-frame fit · Road bank unknown')
        if 'Roll_deg' not in nav or (fits.calibrated and 'Pitch_deg' not in nav):
            self.fit_blocker = warning('Missing VN-300 attitude for roll fit')
        elif not {'Vel_N_mps', 'Vel_E_mps'}.issubset(nav):
            self.fit_blocker = warning('Missing VN-300 horizontal velocity')
        elif can_filter and not self.has_motion_windows:
            self.fit_blocker = warning('No valid motion windows in this run', 'caution')
        elif can_filter and not moving:
            self.fit_blocker = warning(f'No samples above {MIN_SLIP_SPEED:g} m/s', 'caution')
        elif can_filter and not attitude:
            self.fit_blocker = warning('No valid roll attitude samples', 'caution')

    def snapshot(self, frame, recorded):
        values = {name: series[frame] for name, series in self.derived.items()
                  if frame < len(series) and finite(series[frame])}
        for name, value in recorded.items():
            if finite(value) or name not in values:
                values[name] = value
        fits = {}
        for side in ('Left', 'Right'):
            name = f'SRT Roll Fit {side}'
            if finite(values.get(name)):
                fits[name] = 'Recorded road-relative fit'
            elif finite(value := recorded.get(f'SRT Sensor Roll Fit {side}')):
                values[name] = value
                fits[name] = 'Recorded sensor-frame fit · Road bank unknown'
            elif side in self.fit_values:
                values[name] = self.fit_values[side]
                fits[name] = self.fit_label

        row = dict.fromkeys(MOTION_INPUTS, NAN) | {
            name: series[frame] if frame < len(series) else NAN for name, series in self.raw.items()
        }
        notices = self.calibration.warnings(row, self.raw, frame < len(self.motion_ready) and self.motion_ready[frame], values)
        for side in ('Left', 'Right'):
            name = f'SRT Roll Fit {side}'
            if not finite(values.get(name)):
                if self.fit_blocker is not None:
                    notices[name] = self.fit_blocker
                elif self.has_motion_windows:
                    notices[name] = warning(f'Need 5 steady {side.lower()} samples across 0.20 g', 'caution')
        return {'values': values, 'warnings': notices, 'roll_fit_labels': fits}


class LiveDynamics:
    """Causal 20 Hz attitude diagnostics from the actual binary sensor clock."""

    def __init__(self, params):
        self.calibration = Dynamics(params)
        self.radii = parameter(params, 'effective_rolling_radii_m_fl_fr_rl_rr',
                               lambda value: vector(value, 4) and all(map(positive, value)))
        self.reset()

    def reset(self):
        self.previous_time = None
        self.next_time = None
        self.motion = deque(maxlen=4)
        self.roll_points = []
        self.roll_bin = None
        self.roll_history = deque()
        self.roll_fits = {}
        self.latest = {}
        self.latest_row = None
        self.latest_fields = {}
        self.motion_ready = False

    def observe(self, fields, auxiliary):
        time_s = fields.get('Pi_Elapsed_Time_s')
        if not finite(time_s) and finite(fields.get('Binary_TimeStartup_ns')):
            time_s = fields['Binary_TimeStartup_ns'] / 1e9
        if not finite(time_s):
            return
        if self.previous_time is not None and not 0 < time_s - self.previous_time <= .075:
            self.reset()
        self.previous_time = time_s
        if self.next_time is not None and time_s < self.next_time - 1e-5:
            return
        self.next_time = (self.next_time if self.next_time is not None else time_s) + .05
        row = {name: value if finite(value := fields.get(name)) else NAN for name in MOTION_INPUTS}
        row.update(auxiliary)
        linear = tuple(row[k] for k in LINEAR)
        angular = tuple(row[k] for k in ANGULAR)
        solution = solution_ok(row)
        estimate = None
        if solution and all(map(finite, (*linear, *angular))):
            self.motion.append((time_s, linear, angular))
            if len(self.motion) == self.motion.maxlen:
                first, *_, last = self.motion
                mean = lambda index: tuple(fmean(axis) for axis in zip(*(entry[index] for entry in self.motion)))
                span = last[0] - first[0]
                estimate = (mean(1), mean(2), tuple((b - a) / span for a, b in zip(first[2], last[2])))
        else:
            self.motion.clear()
        derived = self.calibration.calculate(row, estimate, include_gps=False)
        self.latest = {name: derived[name] for name in TRACK_DYNAMICS_CHANNELS if name in derived}
        self.latest_row = row
        self.latest_fields = fields
        self.motion_ready = estimate is not None
        self.observe_roll(time_s, row, derived)

    def observe_roll(self, time_s, row, derived):
        calibration = self.calibration
        frame = 'Body' if calibration.rotation is not None else 'Sensor'
        bank_known = frame == 'Body' and calibration.road_bank is not None
        roll_channel = 'SRT Road Relative Body Roll' if bank_known else f'SRT {frame} Roll'
        yaw_channel = 'SRT Yaw Rate' if frame == 'Body' else 'SRT Sensor Yaw Rate'
        window = math.floor(time_s * 2)
        if window != self.roll_bin:
            if self.roll_bin is not None:
                point = steady_roll_sample(self.roll_points, 10)
                if point is not None:
                    self.roll_history.append((self.roll_bin / 2, point))
            self.roll_bin, self.roll_points = window, []
            while self.roll_history and time_s - self.roll_history[0][0] > 60:
                self.roll_history.popleft()
            self.roll_fits = {
                side: roll_slope([point for _, point in self.roll_history if point[0] * sign > 0])[1]
                for side, sign in (('Left', -1), ('Right', 1))
            }
        if math.hypot(row['Vel_N_mps'], row['Vel_E_mps']) > MIN_SLIP_SPEED:
            ay = derived.get('SRT CG Lin Lat Accel', derived.get(f'SRT {frame} Lin Lat Accel', NAN))
            ax = derived.get('SRT CG Lin Long Accel', derived.get(f'SRT {frame} Lin Long Accel', NAN))
            sample = (ay, ax, math.radians(derived.get(yaw_channel, NAN)), derived.get(roll_channel, NAN))
            if all(map(finite, sample)):
                self.roll_points.append(sample)

    def snapshot(self):
        calibration = self.calibration
        values = {**self.latest, **{f'SRT Roll Fit {side}': value for side, value in self.roll_fits.items()}}
        return {'values': values, 'warnings': self.calibration.warnings(self.latest_row, self.latest_fields, self.motion_ready, values),
                'radii_m': self.radii,
                'roll_reference': ('Road-relative' if calibration.road_bank is not None else 'Body attitude')
                if calibration.rotation is not None else 'Sensor attitude',
                'calibrated': calibration.rotation is not None}


def run_summary(rows, motion, results, hz, dynamics, windows=()):
    fits = RollFits(hz, dynamics, windows)
    moving = tracked = steering = overlap = 0
    stationary_ay = []
    for index, (row, filtered, result) in enumerate(zip(rows, motion, results)):
        speed = math.hypot(row['Vel_N_mps'], row['Vel_E_mps'])
        moving_now = speed > MIN_SLIP_SPEED
        tracked_now = solution_ok(row)
        steering_now = finite(row.get(STEERING[0])) and row.get(STEERING[1]) == 0
        moving += moving_now
        tracked += moving_now and tracked_now
        steering += moving_now and steering_now
        overlap += moving_now and tracked_now and steering_now
        if speed < 0.5 and 'SRT Sensor Lin Lat Accel' in result:
            stationary_ay.append(result['SRT Sensor Lin Lat Accel'])
        fits.observe(index, row, filtered, result)
    return {
        'navigation_hz': hz, 'moving_s': moving / hz, 'moving_with_ins_quality_s': tracked / hz,
        'moving_with_steering_s': steering / hz,
        'moving_with_ins_quality_and_steering_s': overlap / hz,
        'stationary_median_sensor_linear_lateral_g': median(stationary_ay) if stationary_ay else None,
        **fits.summary(),
        'valid_samples_by_channel': {name: sum(finite(row.get(name)) for row in results)
                                     for name in sorted({name for row in results for name in row})},
    }


def ld_unit(name):
    if name in GPS_UNITS:
        return GPS_UNITS[name]
    if name.endswith('Valid'):
        return ''
    if name.startswith(('SRT Roll Fit ', 'SRT Sensor Roll Fit ')):
        return 'deg/g'
    if name.endswith('Accel') and 'Yaw' not in name:
        return 'g'
    for suffix, unit in (('Yaw Accel', 'deg/s^2'), ('Rate', 'deg/s'), ('Force Est', 'N'),
                         ('Pct', '%'), ('Travel', 'mm'), ('Velocity', 'mm/s')):
        if name.endswith(suffix):
            return unit
    return 'deg'


def stage_dynamics(directory, rows, hz, dynamics, report, reserve_bytes, *, existing=(), include_gps=False,
                   include_sensor_roll_fits=False):
    """Stage only channels that obtain a valid value. Capture starts at the existing time zero."""
    fits = RollFits(hz, dynamics)
    streams = []
    named = {name.casefold() for name in existing}

    def write_samples(stage, elapsed, values, rate):
        new = tuple(name for name, value in values.items() if name.casefold() not in named and finite(value))
        if new:
            stream = CaptureStream(directory / f'{len(streams)}.bin', 'D',
                                   [(name, ld_unit(name)) for name in new], rate)
            streams.append((new, stream, stage.enter_context(stream.path.open('ab'))))
            named.update(name.casefold() for name in new)
        for names, stream, handle in streams:
            if stream.hz == rate:
                stream.append(handle, elapsed, (values.get(name) for name in names))

    slots = 0
    with ExitStack() as stage:
        for index, (row, motion) in enumerate(motion_samples(rows, hz)):
            slots = index + 1
            if index % 4096 == 0 and shutil.disk_usage(directory).free < reserve_bytes + 1024 * 1024:
                raise OSError('Insufficient staging space for vehicle dynamics')
            result = dynamics.calculate(row, motion, include_gps=include_gps)
            fits.observe(index, row, motion, result)
            write_samples(stage, index / hz, result, hz)

        summary = fits.summary()
        if slots and (fits.road_relative or (include_sensor_roll_fits and not fits.calibrated)):
            prefix = 'SRT Roll Fit' if fits.road_relative else 'SRT Sensor Roll Fit'
            values = {name: fit['slope_deg_per_g'] for side, fit in summary['roll_fit'].items()
                      if (name := f'{prefix} {side.title()}').casefold() not in named
                      and fit['slope_deg_per_g'] is not None}
            if values:
                roll = CaptureStream(directory / 'roll-fit.bin', 'D',
                                     [(name, ld_unit(name)) for name in values], 1)
                with roll.path.open('ab') as handle:
                    for second in range((slots - 1) // hz + 1):
                        roll.append(handle, second, values.values())
                streams.append((tuple(values), roll, None))

    report.update(summary, channels=[name for names, _, _ in streams for name in names])
    return [stream for _, stream, _ in streams]


def capture_values(group, index):
    for block in group.blocks(group.rate, {'slot_collisions': 0}):
        yield from (row[index] for row in block)


def stage_recording(directory, groups, dynamics, report):
    indexes = {group: {name: i for i, (name, _) in enumerate(group.columns)} for group in groups}
    nav = next((group for group, index in indexes.items()
                if group.source == 'B' and REQUIRED.issubset(index)), None)
    if nav is None:
        report['status'] = 'no binary VN300 motion'
        return []
    nav_names = indexes[nav]
    selected = tuple((name, nav_names.get(name)) for name in MOTION_INPUTS)
    rows = ({name: row[index] if index is not None else NAN for name, index in selected}
            for block in nav.blocks(nav.rate, {'slot_collisions': 0}) for row in block)
    signals = {}
    for name in STEERING:
        source = next((group for group in groups if group.source == 'S' and name in indexes[group]), None)
        if source is not None:
            signals[name] = aligned_signal(capture_values(source, indexes[source][name]), source.rate, nav.rate)
    for corner, pot in dynamics.pots.items():
        matches = [(group, index) for group in groups for index, column in enumerate(group.columns)
                   if column == (pot['channel'], pot['unit'])]
        if len(matches) == 1:
            source, index = matches[0]
            signals[corner] = aligned_signal(capture_values(source, index), source.rate, nav.rate, pot)
    rows = merge_signals(rows, signals, dynamics.pots)
    extra = stage_dynamics(directory, rows, nav.rate, dynamics, report, sum(g.size_bytes() for g in groups))
    report['status'] = 'saved' if extra else 'no valid derived samples'
    return extra


def backfill_log(source, destination, dynamics):
    channels = read_channels(source)
    report = {'file': source.name, 'channels': []}
    with TemporaryDirectory(prefix='.srt-vd-', dir=destination.parent) as temporary:
        with source.open('rb') as stream:
            rows, hz = ld_rows(channels, dynamics.pots, stream)
            extra = [] if rows is None else stage_dynamics(
                Path(temporary), rows, hz, dynamics, report, source.stat().st_size,
                existing=[c.name for c in channels], include_gps=True, include_sensor_roll_fits=True,
            )
        copy_with_derived_channels(source, destination, extra)
    report['status'] = 'enriched' if extra else 'copied without derived channels'
    return report


def backfill_directory(source, destination, dynamics):
    files = sorted(source.glob('*.ld')) if source.is_dir() else [source]
    if not files:
        raise ValueError('No historical LD files found')
    destination.mkdir(parents=True, exist_ok=True)
    if any(path.parent.resolve() == destination.resolve() for path in files):
        raise ValueError('Choose an output folder separate from the historical logs')
    reports = []
    for path in files:
        try:
            target = destination / path.name
            if target.exists() or target.is_symlink():
                reports.append({'file': path.name, 'status': 'output already exists'})
            else:
                reports.append(backfill_log(path, target, dynamics))
        except (OSError, TypeError, ValueError, KeyError) as error:
            reports.append({'file': path.name, 'status': 'error', 'error': str(error)})
    return reports


def write_companion(path, source, results, hz):
    units = {name: ld_unit(name) for name in sorted({k for row in results for k, v in row.items() if finite(v)})}
    if not units:
        raise ValueError('No valid data to export')
    with source.open('rb') as stream:
        header = read_ld_header(stream)
    start = datetime.strptime(decode_ld_text(header[94:110]) + ' ' + decode_ld_text(header[126:142]),
                              '%d/%m/%Y %H:%M:%S')
    metadata = read_ld_run_metadata(source)
    with TemporaryDirectory(prefix='.srt-vd-', dir=path.parent) as temporary:
        staged = Path(temporary) / path.name
        capture = LdCapture(staged, start, metadata)
        for i, row in enumerate(results):
            capture.append('B', i / hz, {name: row.get(name) for name in units}, units=units, hz=hz)
        capture.finish()
        # Atomically publish a new file. Refuse any existing path, including the input.
        os.link(staged, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log', type=Path)
    parser.add_argument('--vehicle', type=Path, help='Vehicle and setup JSON')
    parser.add_argument('--out', type=Path, help='Optional new i2 Pro companion .ld')
    parser.add_argument('--backfill', type=Path, metavar='OUTPUT_DIRECTORY',
                        help='Write enriched copies of a historical LD file or directory of LD files')
    parser.add_argument('--inventory', action='store_true', help='Print LD channel names, units, storage and rates')
    parser.add_argument('--window', type=float, nargs=2, action='append', metavar=('START', 'END'),
                        help='Include only this source-time interval (s) in the roll fit. Repeat as needed.')
    args = parser.parse_args()
    try:
        if args.inventory:
            if args.out or args.backfill or args.window or args.vehicle:
                raise ValueError('--inventory is a separate operation')
            print(json.dumps([{'channel': c.name, 'source': c.source, 'unit': c.unit, 'hz': c.hz,
                               'storage': {'f': 'float32', 'd': 'float64', 'e': 'float16',
                                           'h': 'int16', 'i': 'int32'}[c.kind], 'slots': c.count}
                              for c in read_channels(args.log)], indent=2))
            return
        windows = args.window or ()
        if any(not (finite(a) and finite(b) and 0 <= a < b) for a, b in windows):
            raise ValueError('Each --window needs finite times with 0 <= start < end')
        if args.out and args.out.suffix.lower() != '.ld':
            raise ValueError('--out must end in .ld')
        params = load_parameters(args.vehicle)
        dynamics = Dynamics(params)
        if args.backfill:
            if args.out or args.window:
                raise ValueError('--backfill is a separate operation from --out and --window')
            report = backfill_directory(args.log, args.backfill, dynamics)
            print(json.dumps(report, indent=2))
            if any(item['status'] == 'error' for item in report):
                return 1
            return 0
        rows, hz = load_run(args.log, params)
        motion = [filtered for _, filtered in motion_samples(rows, hz)]
        results = [dynamics.calculate(row, filtered) for row, filtered in zip(rows, motion)]
        if args.out:
            write_companion(args.out, args.log, results, hz)
        print(json.dumps(run_summary(rows, motion, results, hz, dynamics, windows), indent=2))
    except (TypeError, ValueError, KeyError, OSError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    raise SystemExit(main())
