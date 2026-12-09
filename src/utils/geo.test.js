import { describe, it, expect } from "vitest";
import { distanceKm, STATUS_FLOW, STATUS_LABEL } from "./geo";

describe("distanceKm", () => {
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
});

describe("booking status flow", () => {
  it("follows the required order", () => {
    expect(STATUS_FLOW).toEqual(["pending", "accepted", "on_the_way", "arrived", "repairing", "completed"]);
  });
  it("has a label for every status plus rejected", () => {
    [...STATUS_FLOW, "rejected"].forEach((s) => expect(STATUS_LABEL[s]).toBeTruthy());
  });
});
