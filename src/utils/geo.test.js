import { describe, it, expect } from "vitest";
import { DEFAULT_ZONES, distanceKm, estimateFare, findActiveZone, isInsideServiceArea, STATUS_FLOW, STATUS_LABEL } from "./geo";

describe("distanceKm & service zones", () => {
  it("is 0 for the same point", () => {
    expect(distanceKm({ lat: 10.79, lng: 78.7 }, { lat: 10.79, lng: 78.7 })).toBeCloseTo(0, 5);
  });
  it("Tiruchirappalli → Chennai is roughly 300-340 km (straight line)", () => {
    const d = distanceKm({ lat: 10.7905, lng: 78.7047 }, { lat: 13.0827, lng: 80.2707 });
    expect(d).toBeGreaterThan(300);
    expect(d).toBeLessThan(340);
  });
  it("is symmetric", () => {
    const a = { lat: 11.34, lng: 77.72 }, b = { lat: 10.79, lng: 78.7 };
    expect(distanceKm(a, b)).toBeCloseTo(distanceKm(b, a), 8);
  });
  it("matches configured service zones and calculates transparent fare estimates", () => {
    const inside = { lat: 10.8128, lng: 78.6865 };
    const outside = { lat: 13.0827, lng: 80.2707 };
    expect(isInsideServiceArea(inside, DEFAULT_ZONES)).toBe(true);
    expect(isInsideServiceArea(outside, DEFAULT_ZONES)).toBe(false);
    const zone = findActiveZone(inside, DEFAULT_ZONES);
    const fare = estimateFare("puncture", 4, zone, "normal");
    expect(fare.baseCharge).toBe(150);
    expect(fare.distanceCharge).toBe(60);
    expect(fare.estimatedFare).toBe(210);
  });
});

describe("booking status flow", () => {
  it("follows the required order", () => {
    expect(STATUS_FLOW).toEqual(["pending", "accepted", "on_the_way", "arrived", "repairing", "completed"]);
  });
  it("has a label for every status plus rejected & cancelled", () => {
    [...STATUS_FLOW, "rejected", "cancelled"].forEach((s) => expect(STATUS_LABEL[s]).toBeTruthy());
  });
});
