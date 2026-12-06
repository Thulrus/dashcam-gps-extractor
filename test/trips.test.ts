import { describe, expect, it } from 'vitest';
import { bearing, buildTrips, haversine, sampleAt, type TrackPoint } from '../src/lib/trips';

const T0 = Date.UTC(2024, 5, 1, 12, 0, 0);
const pt = (s: number, lat: number, lon: number, extra: Partial<TrackPoint> = {}): TrackPoint => ({
  time: T0 + s * 1000,
  lat,
  lon,
  speed: 36,
  file: 0,
  ...extra,
});

describe('buildTrips', () => {
  it('merges front and rear camera duplicates', () => {
    const front = [pt(0, 10, 20), pt(1, 10.0001, 20)];
    const rear = front.map((p) => ({ ...p, file: 1 }));
    const trips = buildTrips([...rear, ...front]);
    expect(trips).toHaveLength(1);
    expect(trips[0].points).toHaveLength(2);
  });

  it('splits trips at gaps longer than 10 minutes', () => {
    const trips = buildTrips([pt(0, 10, 20), pt(1, 10.0001, 20), pt(1000, 10.01, 20), pt(1001, 10.0101, 20)]);
    expect(trips).toHaveLength(2);
  });

  it('accumulates distance per point and ignores GPS jumps', () => {
    const [trip] = buildTrips([pt(0, 10, 20), pt(1, 10.0001, 20), pt(2, 11, 20) /* 110 km in 1 s */, pt(3, 11.0001, 20)]);
    const step = haversine({ lat: 10, lon: 20 }, { lat: 10.0001, lon: 20 });
    expect(trip.cumDist[1]).toBeCloseTo(step, 3);
    expect(trip.cumDist[2]).toBeCloseTo(step, 3); // jump skipped
    expect(trip.distance).toBeCloseTo(2 * step, 3);
  });
});

describe('sampleAt', () => {
  const [trip] = buildTrips([pt(0, 10, 20, { alt: 100 }), pt(10, 10.001, 20, { alt: 200, speed: 72 })]);

  it('interpolates position, speed, altitude and distance', () => {
    const s = sampleAt(trip, T0 + 5000);
    expect(s.lat).toBeCloseTo(10.0005, 7);
    expect(s.speed).toBeCloseTo(54, 5);
    expect(s.alt).toBeCloseTo(150, 5);
    expect(s.distance).toBeCloseTo(trip.distance / 2, 3);
    expect(s.index).toBe(0);
  });

  it('clamps outside the trip', () => {
    expect(sampleAt(trip, T0 - 1e6).lat).toBe(10);
    expect(sampleAt(trip, T0 + 1e9).lat).toBe(10.001);
  });

  it('derives heading from movement when no course is recorded', () => {
    expect(sampleAt(trip, T0 + 5000).heading).toBeCloseTo(0, 0); // due north
  });

  it('interpolates heading across north without spinning', () => {
    const [t] = buildTrips([pt(0, 0, 0, { heading: 350 }), pt(10, 0.001, 0, { heading: 10 })]);
    const h = sampleAt(t, T0 + 5000).heading;
    expect(Math.min(h, 360 - h)).toBeLessThan(1);
  });

  it('does not interpolate across a recording gap', () => {
    const [t] = buildTrips([pt(0, 10, 20), pt(300, 10.1, 20)]);
    expect(sampleAt(t, T0 + 150_000).lat).toBe(10);
  });
});

describe('bearing', () => {
  it('points east and south correctly', () => {
    expect(bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(90, 3);
    expect(bearing({ lat: 1, lon: 0 }, { lat: 0, lon: 0 })).toBeCloseTo(180, 3);
  });
});
